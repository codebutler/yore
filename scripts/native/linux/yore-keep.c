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
// calls nobody: no network, no other program's socket, no other process. Where that
// cannot be done it does not start; `yore-keep --can-shut-in` ends with 0 where it can.
#include "../../../sdk/platform/native/linux/shut-in.h"

#include <libgen.h>
#include <poll.h>
#include <sched.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/signalfd.h>
#include <sys/socket.h>
#include <sys/wait.h>

enum { GRACE_MS = 3000, PATHS = 8 };

struct limits {
  const char *readable[PATHS];
  int count;
  /// Where it makes its sockets, or null.
  const char *sockets;
};

/// Reads its own folder, the system's libraries and a few facts about the
/// computer, beside what is named; writes nothing.
static bool few_files(int abi, const struct limits *limits, const char *program) {
  const uint64_t runs = SHUT_IN_READS | LANDLOCK_ACCESS_FS_EXECUTE;
  // (Of the program itself, not of a link to it.)
  char *own = realpath(program, NULL);
  if (!own) return false;
  enum { FIXED = 12 };
  struct shut_in_path paths[FIXED + PATHS] = {
      {dirname(own), runs},
      // Every program starts with the loader of its libraries.
      {"/usr/lib", runs},
      {"/usr/lib64", runs},
      {"/usr/share", SHUT_IN_READS},
      {"/etc/ld.so.cache", SHUT_IN_READS},
      {"/dev/urandom", SHUT_IN_READS},
      // Not /proc: what other programs were started with is there.
      {"/proc/cpuinfo", SHUT_IN_READS},
      {"/proc/meminfo", SHUT_IN_READS},
      // Where its own stack is: the C library reads it there.
      {"/proc/self/maps", SHUT_IN_READS},
      {"/sys/devices/system/cpu", SHUT_IN_READS},
      {"/sys/devices/system/node", SHUT_IN_READS},
      {limits->sockets, LANDLOCK_ACCESS_FS_MAKE_SOCK | LANDLOCK_ACCESS_FS_REMOVE_FILE},
  };
  for (int i = 0; i < limits->count; i++)
    paths[FIXED + i] = (struct shut_in_path){limits->readable[i], SHUT_IN_READS};
  bool done = shut_in_files(abi, paths, FIXED + (size_t)limits->count);
  free(own);
  return done;
}

#define LET(call) ON(call, 1), PASS
// On arm64 alone.
#ifndef PR_SVE_GET_VL
#define PR_SVE_GET_VL 51
#endif
#ifndef PR_SME_GET_VL
#define PR_SME_GET_VL 64
#endif

/// What a program with threads needs to read its files, reckon and answer on a
/// socket. All else is as if the kernel did not have it: a stranger's file finds
/// nothing to call that changes a file, its rights, its owner or its times
/// (Landlock asks nothing for some of those), and nobody to signal.
static bool few_calls(void) {
  const uint32_t self = (uint32_t)getpid();
  const struct sock_filter filter[] = {
      SHUT_IN_BEGIN
      LET(SYS_futex), LET(SYS_read), LET(SYS_write), LET(SYS_readv), LET(SYS_writev), LET(SYS_pread64),
      LET(SYS_clock_gettime), LET(SYS_sched_yield), LET(SYS_ppoll), LET(SYS_recvfrom), LET(SYS_sendto),
      LET(SYS_recvmsg), LET(SYS_sendmsg),
      // Which files, Landlock says. Before its third version it does not say
      // that none is emptied as it is opened to be read.
      REFUSE_IF(SYS_openat, 2, BPF_JSET, O_TRUNC),
      LET(SYS_close), LET(SYS_fstat), LET(SYS_newfstatat), LET(SYS_statx), LET(SYS_statfs), LET(SYS_fstatfs),
      LET(SYS_lseek), LET(SYS_fadvise64), LET(SYS_readlinkat), LET(SYS_faccessat), LET(SYS_getdents64),
      LET(SYS_getcwd), LET(SYS_unlinkat), LET(SYS_dup), LET(SYS_dup3), LET(SYS_pipe2), LET(SYS_eventfd2),
      // Nobody else is signalled when a file is ready (F_SETOWN).
      ON(SYS_fcntl, 5), ARGUMENT(1), IF(BPF_JGT, F_SETFL, 2), UNLESS(BPF_JEQ, F_DUPFD_CLOEXEC, 1), REFUSE, PASS,
      LET(SYS_mmap), LET(SYS_mprotect), LET(SYS_munmap), LET(SYS_mremap), LET(SYS_madvise), LET(SYS_mincore),
      LET(SYS_mlock), LET(SYS_munlock), LET(SYS_brk), LET(SYS_membarrier),
      // Threads, and no process of its own; clone3 hides which it is.
      PASS_IF(SYS_clone, 0, BPF_JSET, CLONE_THREAD),
      LET(SYS_set_robust_list), LET(SYS_set_tid_address), LET(SYS_gettid), LET(SYS_getpid), LET(SYS_getuid),
      LET(SYS_geteuid), LET(SYS_getgid), LET(SYS_getegid), LET(SYS_sched_getaffinity), LET(SYS_getcpu),
#ifdef SYS_rseq
      LET(SYS_rseq),
#endif
      LET(SYS_clock_getres), LET(SYS_clock_nanosleep), LET(SYS_nanosleep), LET(SYS_gettimeofday),
      LET(SYS_getrusage), LET(SYS_uname), LET(SYS_sysinfo), LET(SYS_getrandom),
      ONLY_ITS_OWN(SYS_prlimit64, self),
      LET(SYS_rt_sigaction), LET(SYS_rt_sigprocmask), LET(SYS_rt_sigreturn), LET(SYS_sigaltstack),
      // A JavaScript engine's threads wait with it while its memory is tidied.
      LET(SYS_rt_sigsuspend),
      LET(SYS_restart_syscall), PASS_IF(SYS_tgkill, 0, BPF_JEQ, self),
      // Its threads' names and the width of its vectors; not whether it dies
      // with its keeper.
      ON(SYS_prctl, 6), ARGUMENT(0), UNLESS(BPF_JEQ, PR_SET_NAME, 3), UNLESS(BPF_JEQ, PR_SVE_GET_VL, 2),
      UNLESS(BPF_JEQ, PR_SME_GET_VL, 1), REFUSE, PASS,
      // A socket on this computer that speaks to who called it: another kind
      // sends to whom it likes, and so does a pair of them (socketpair).
      ON(SYS_socket, 7), ARGUMENT(0), IF(BPF_JEQ, AF_UNIX, 3), ARGUMENT(1),
      BPF_STMT(BPF_ALU | BPF_AND | BPF_K, 0xf), UNLESS(BPF_JEQ, SOCK_STREAM, 1), REFUSE, PASS,
      LET(SYS_bind), LET(SYS_listen), LET(SYS_accept), LET(SYS_accept4), LET(SYS_getsockname),
      LET(SYS_getpeername), LET(SYS_setsockopt), LET(SYS_getsockopt), LET(SYS_shutdown), LET(SYS_pselect6),
      LET(SYS_epoll_create1), LET(SYS_epoll_ctl), LET(SYS_epoll_pwait),
      LET(SYS_execve), LET(SYS_exit), LET(SYS_exit_group),
#if defined __x86_64__
      REFUSE_IF(SYS_open, 1, BPF_JSET, O_TRUNC),
      LET(SYS_stat), LET(SYS_lstat), LET(SYS_access), LET(SYS_readlink), LET(SYS_unlink), LET(SYS_getdents),
      LET(SYS_dup2), LET(SYS_pipe), LET(SYS_poll), LET(SYS_select), LET(SYS_epoll_create), LET(SYS_epoll_wait),
      LET(SYS_arch_prctl), LET(SYS_getrlimit), LET(SYS_time),
#endif
      ABSENT,
  };
  return shut_in_calls(filter, sizeof filter / sizeof *filter);
}

static void shut_in(const struct limits *limits, const char *program) {
  int abi = shut_in_abi();
  if (abi && few_files(abi, limits, program) && few_calls()) return;
  if (abi) fprintf(stderr, "yore-keep: it could not be shut in: %s\n", strerror(errno));
  else fputs("yore-keep: this computer's Linux has no Landlock, which would keep it from the user's files\n", stderr);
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
  if (argc == 2 && !strcmp(argv[1], "--can-shut-in")) {
    if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0)) return 1;
    shut_in(&limits, argv[0]);
    return 0;
  }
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
