// `yore-keep [--read <path>]… [--socket <folder>] <program> [argument …]`: runs a
// program that must not outlive the one that started it. It holds the starter's
// end of its standard input: when that closes, however the starter ended, the
// program is told to end, and killed when it does not. The program itself dies
// with this one.
//
// It is for work in the background: it gives way to everything else, and when
// the computer runs out of memory it goes first.
//
// With `--read` or `--socket` the program is shut in, for one that reads what a
// stranger made: it opens what is named, the system's own programs and a few facts
// about the computer, all to read, and answers on sockets it makes in <folder>. It
// calls nobody: no network, no other program's socket, no other process.
#include <errno.h>
#include <fcntl.h>
#include <libgen.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/landlock.h>
#include <linux/seccomp.h>
#include <poll.h>
#include <sched.h>
#include <signal.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/signalfd.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>

enum { GRACE_MS = 3000, PATHS = 8 };

struct limits {
  const char *readable[PATHS];
  int count;
  /// Where it makes its sockets, or null.
  const char *sockets;
};

#define READS (LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_READ_DIR)

/// Lets `path`, and what is below it, be used as `access` says.
static bool allow(int rules, const char *path, uint64_t access) {
  int opened = open(path, O_PATH | O_CLOEXEC);
  // What is not there needs no leave.
  if (opened < 0) return true;
  struct stat about;
  if (fstat(opened, &about) == 0 && !S_ISDIR(about.st_mode))
    access &= LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_EXECUTE;
  struct landlock_path_beneath_attr below = {.allowed_access = access, .parent_fd = opened};
  bool done = syscall(SYS_landlock_add_rule, rules, LANDLOCK_RULE_PATH_BENEATH, &below, 0) == 0;
  close(opened);
  return done;
}

/// Opens no other files. All rights the kernel knows are named: one that is not
/// would be one it has.
static bool few_files(int abi, const struct limits *limits, const char *program) {
  struct landlock_ruleset_attr all = {
      .handled_access_fs = READS | LANDLOCK_ACCESS_FS_EXECUTE | LANDLOCK_ACCESS_FS_WRITE_FILE |
                           LANDLOCK_ACCESS_FS_REMOVE_DIR | LANDLOCK_ACCESS_FS_REMOVE_FILE |
                           LANDLOCK_ACCESS_FS_MAKE_CHAR | LANDLOCK_ACCESS_FS_MAKE_DIR |
                           LANDLOCK_ACCESS_FS_MAKE_REG | LANDLOCK_ACCESS_FS_MAKE_SOCK |
                           LANDLOCK_ACCESS_FS_MAKE_FIFO | LANDLOCK_ACCESS_FS_MAKE_BLOCK |
                           LANDLOCK_ACCESS_FS_MAKE_SYM | (abi >= 2 ? LANDLOCK_ACCESS_FS_REFER : 0) |
                           (abi >= 3 ? LANDLOCK_ACCESS_FS_TRUNCATE : 0) |
                           (abi >= 5 ? LANDLOCK_ACCESS_FS_IOCTL_DEV : 0),
      .handled_access_net = abi >= 4 ? LANDLOCK_ACCESS_NET_BIND_TCP | LANDLOCK_ACCESS_NET_CONNECT_TCP : 0,
      .scoped = abi >= 6 ? LANDLOCK_SCOPE_ABSTRACT_UNIX_SOCKET | LANDLOCK_SCOPE_SIGNAL : 0,
  };
  int rules = (int)syscall(SYS_landlock_create_ruleset, &all, sizeof all, 0);
  if (rules < 0) return false;
  char *own = strdup(program);
  // Not /proc: what other programs were started with is there.
  static const char *const system[] = {"/etc/ld.so.cache", "/proc/cpuinfo", "/proc/meminfo",
                                       "/sys/devices/system/cpu", "/sys/devices/system/node",
                                       "/dev/urandom"};
  bool done = own && allow(rules, dirname(own), READS | LANDLOCK_ACCESS_FS_EXECUTE) &&
              allow(rules, "/usr", READS | LANDLOCK_ACCESS_FS_EXECUTE);
  for (size_t i = 0; i < sizeof system / sizeof *system; i++) done = done && allow(rules, system[i], READS);
  for (int i = 0; i < limits->count; i++) done = done && allow(rules, limits->readable[i], READS);
  if (limits->sockets)
    done = done && allow(rules, limits->sockets, LANDLOCK_ACCESS_FS_MAKE_SOCK | LANDLOCK_ACCESS_FS_REMOVE_FILE);
  done = done && syscall(SYS_landlock_restrict_self, rules, 0) == 0;
  free(own);
  close(rules);
  return done;
}

#if defined __aarch64__
#define MACHINE AUDIT_ARCH_AARCH64
#elif defined __x86_64__
#define MACHINE AUDIT_ARCH_X86_64
#else
#error "yore-keep knows aarch64 and x86_64"
#endif
#define RETURN(what) BPF_STMT(BPF_RET | BPF_K, what)
#define REFUSE RETURN(SECCOMP_RET_ERRNO | EPERM)
#define DENY(call) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, call, 0, 1), REFUSE
#define ARGUMENT(which) \
  BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args) + (which) * sizeof(uint64_t))
/// The same on both machines, and not in every C library's headers.
#define CALL_CLONE3 435

/// Listens on a socket of its own, and calls nobody.
static bool few_calls(void) {
  struct sock_filter filter[] = {
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, arch)),
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, MACHINE, 1, 0),
      RETURN(SECCOMP_RET_KILL_PROCESS),
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
#if defined __x86_64__
      // The same calls by other numbers (x32).
      BPF_JUMP(BPF_JMP | BPF_JGE | BPF_K, 0x40000000, 0, 1),
      RETURN(SECCOMP_RET_KILL_PROCESS),
#endif
      // Its flags are in memory, where no filter looks; clone's are not.
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, CALL_CLONE3, 0, 1),
      RETURN(SECCOMP_RET_ERRNO | ENOSYS),
      DENY(SYS_connect), DENY(SYS_ptrace), DENY(SYS_process_vm_readv), DENY(SYS_process_vm_writev),
      DENY(SYS_pidfd_open), DENY(SYS_pidfd_getfd), DENY(SYS_pidfd_send_signal), DENY(SYS_kill),
      DENY(SYS_tkill), DENY(SYS_rt_sigqueueinfo), DENY(SYS_rt_tgsigqueueinfo),
      DENY(SYS_unshare), DENY(SYS_setns), DENY(SYS_mount), DENY(SYS_move_mount), DENY(SYS_fsopen),
      DENY(SYS_open_by_handle_at), DENY(SYS_io_uring_setup), DENY(SYS_bpf), DENY(SYS_perf_event_open),
      DENY(SYS_userfaultfd), DENY(SYS_add_key), DENY(SYS_request_key), DENY(SYS_keyctl),
      DENY(SYS_shmget), DENY(SYS_shmat), DENY(SYS_msgget), DENY(SYS_msgsnd), DENY(SYS_msgrcv), DENY(SYS_semget),
      // A signal to a thread is one to itself.
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_tgkill, 0, 4), ARGUMENT(0),
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (uint32_t)getpid(), 1, 0), REFUSE, RETURN(SECCOMP_RET_ALLOW),
      // Threads and programs, but in no world of their own.
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_clone, 0, 4), ARGUMENT(0),
      BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, CLONE_NEWUSER, 0, 1), REFUSE, RETURN(SECCOMP_RET_ALLOW),
      // A socket on this computer, which only speaks to who called it: another
      // kind sends to whom it likes.
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_socket, 0, 6), ARGUMENT(0),
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AF_UNIX, 0, 3), ARGUMENT(1),
      BPF_STMT(BPF_ALU | BPF_AND | BPF_K, 0xf),
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SOCK_STREAM, 1, 0), REFUSE,
      RETURN(SECCOMP_RET_ALLOW),
  };
  struct sock_fprog program = {.len = sizeof filter / sizeof *filter, .filter = filter};
  return syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, 0, &program) == 0;
}

static void shut_in(const struct limits *limits, const char *program) {
  long abi = syscall(SYS_landlock_create_ruleset, NULL, 0, LANDLOCK_CREATE_RULESET_VERSION);
  // Without it the program still calls nobody, so what it reads stays here.
  if (abi < 1) fputs("yore-keep: this kernel has no Landlock: files are not shut\n", stderr);
  if ((abi < 1 || few_files((int)abi, limits, program)) && few_calls()) return;
  fprintf(stderr, "yore-keep: it could not be shut in: %s\n", strerror(errno));
  _exit(126);
}

static void become(char **argv, pid_t keeper, const sigset_t *signals, const struct limits *limits) {
  prctl(PR_SET_PDEATHSIG, SIGKILL);
  if (getppid() != keeper) _exit(1);
  int score = open("/proc/self/oom_score_adj", O_WRONLY | O_CLOEXEC);
  if (score >= 0) {
    ssize_t written = write(score, "900", 3);
    (void)written;
    close(score);
  }
  errno = 0;
  if (nice(10) < 0 && errno) perror("yore-keep: nice");
  prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0);
  int nothing = open("/dev/null", O_RDONLY | O_CLOEXEC);
  if (nothing < 0 || dup2(nothing, STDIN_FILENO) < 0) _exit(1);
  sigprocmask(SIG_UNBLOCK, signals, NULL);
  if (limits->count || limits->sockets) shut_in(limits, argv[0]);
  execv(argv[0], argv);
  fprintf(stderr, "yore-keep: %s: %s\n", argv[0], strerror(errno));
  _exit(127);
}

int main(int argc, char **argv) {
  struct limits limits = {0};
  char **command = argv + 1;
  for (; argc > 1 && command[0] && command[1]; command += 2)
    if (!strcmp(command[0], "--read") && limits.count < PATHS) limits.readable[limits.count++] = command[1];
    else if (!strcmp(command[0], "--socket")) limits.sockets = command[1];
    else break;
  if (argc < 2 || !command[0] || command[0][0] == '-') {
    fputs("usage: yore-keep [--read <path>]… [--socket <folder>] <program> [argument …]\n", stderr);
    return 64;
  }
  sigset_t signals;
  sigemptyset(&signals);
  sigaddset(&signals, SIGCHLD);
  sigaddset(&signals, SIGTERM);
  sigaddset(&signals, SIGINT);
  sigaddset(&signals, SIGHUP);
  sigprocmask(SIG_BLOCK, &signals, NULL);
  int told = signalfd(-1, &signals, SFD_CLOEXEC);
  if (told < 0) {
    perror("yore-keep: signalfd");
    return 1;
  }
  pid_t keeper = getpid(), child = fork();
  if (child < 0) {
    perror("yore-keep: fork");
    return 1;
  }
  if (child == 0) become(command, keeper, &signals, &limits);

  struct pollfd watched[] = {{.fd = told, .events = POLLIN}, {.fd = STDIN_FILENO, .events = POLLIN}};
  bool ending = false;
  for (;;) {
    int ready = poll(watched, ending ? 1 : 2, ending ? GRACE_MS : -1);
    if (ready < 0 && errno != EINTR) break;
    if (ready == 0) kill(child, SIGKILL);
    bool end = false;
    if (ready > 0 && watched[0].revents) {
      struct signalfd_siginfo info;
      if (read(told, &info, sizeof info) == sizeof info && info.ssi_signo != SIGCHLD) end = true;
      int status;
      if (waitpid(child, &status, WNOHANG) == child)
        return WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
    }
    if (ready > 0 && !ending && watched[1].revents) {
      char ignored[256];
      ssize_t size = read(STDIN_FILENO, ignored, sizeof ignored);
      if (size == 0 || (size < 0 && errno != EINTR && errno != EAGAIN)) end = true;
    }
    if (end && !ending) {
      ending = true;
      kill(child, SIGTERM);
    }
  }
  kill(child, SIGKILL);
  return 1;
}
