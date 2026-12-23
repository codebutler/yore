#include "engine.h"

#include <errno.h>
#include <fcntl.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/landlock.h>
#include <linux/seccomp.h>
#include <poll.h>
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <stdarg.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/uio.h>
#include <time.h>
#include <unistd.h>

#define PICTURES 3
/// The longest message the app may send: a game, a film, a saved state.
#define LONGEST (512u << 20)
/// How long it may take to end once it is told to, in seconds.
#define PATIENCE 4

/// What the app says.
enum { HEAR_TAKEN = 1, HEAR_PAUSE, HEAR_RESUME, HEAR_SIZE, HEAR_KEY, HEAR_POINTER, HEAR_WHEEL, HEAR_PADS };
/// What it says.
enum { SAY_READY = 1, SAY_PICTURE, SAY_SOUND, SAY_FAILED };

struct message {
  struct message *next;
  uint32_t kind;
  uint32_t size;
  uint8_t bytes[];
};

static const struct engine_ears *ears;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t heard;
static struct message *first, **last = &first;
static bool over;
static bool paused;
static struct engine_pad pads[ENGINE_PADS];

static pthread_mutex_t saying = PTHREAD_MUTEX_INITIALIZER;
/// Where the app hears it.
static int voice = STDOUT_FILENO;

static uint8_t *memory;
static size_t room;
/// Whether the app has each picture still.
static atomic_bool given[PICTURES];
static int drawing = -1;
static uint32_t drawing_width, drawing_height;

/// Before anything else runs, a library's own beginning too: many an engine
/// prints, and that is no message.
__attribute__((constructor)) static void find_voice(void) {
  int kept = fcntl(STDOUT_FILENO, F_DUPFD_CLOEXEC, 16);
  if (kept < 0) return;
  voice = kept;
  dup2(STDERR_FILENO, STDOUT_FILENO);
  setvbuf(stdout, NULL, _IOLBF, 0);
}

/// Whether what stopped a read or a write passes; waited for, where the other
/// end made this one never wait by itself.
static bool passes(int descriptor, short events) {
  if (errno == EINTR) return true;
  if (errno != EAGAIN) return false;
  struct pollfd until = {.fd = descriptor, .events = events};
  return poll(&until, 1, -1) >= 0 || errno == EINTR;
}

static bool read_all(void *into, size_t size) {
  uint8_t *at = into;
  while (size) {
    ssize_t count = read(STDIN_FILENO, at, size);
    if (count < 0 && passes(STDIN_FILENO, POLLIN)) continue;
    if (count <= 0) return false;
    at += count;
    size -= (size_t)count;
  }
  return true;
}

/// Reads what the app says as it comes, whatever the engine is at: a picture
/// it took is free at once, and the end is not waited for by an engine that
/// hears no more.
static void *listen_for(void *unused) {
  (void)unused;
  for (;;) {
    uint32_t head[2];
    if (!read_all(head, sizeof head) || head[1] > LONGEST) break;
    struct message *next = malloc(sizeof *next + head[1]);
    if (!next) break;
    next->next = NULL;
    next->kind = head[0];
    next->size = head[1];
    if (!read_all(next->bytes, next->size)) {
      free(next);
      break;
    }
    if (next->kind == HEAR_TAKEN) {
      uint32_t which = PICTURES;
      if (next->size >= sizeof which) memcpy(&which, next->bytes, sizeof which);
      if (which < PICTURES) atomic_store(&given[which], false);
      free(next);
      continue;
    }
    pthread_mutex_lock(&lock);
    *last = next;
    last = &next->next;
    pthread_cond_signal(&heard);
    pthread_mutex_unlock(&lock);
  }
  pthread_mutex_lock(&lock);
  over = true;
  pthread_cond_signal(&heard);
  pthread_mutex_unlock(&lock);
  sleep(PATIENCE);
  _exit(0);
}

void engine_open(const struct engine_ears *with) {
  ears = with;
  // Nobody reads any more: its input ends too, and that is what it goes by.
  signal(SIGPIPE, SIG_IGN);
  // The app says when it crashes; the desktop need not say it again.
  prctl(PR_SET_DUMPABLE, 0);
  struct stat about;
  if (fstat(3, &about) == 0 && about.st_size > 0) {
    void *mapped = mmap(NULL, (size_t)about.st_size, PROT_READ | PROT_WRITE, MAP_SHARED, 3, 0);
    if (mapped != MAP_FAILED) {
      memory = mapped;
      room = (size_t)about.st_size / PICTURES / 4096 * 4096;
    }
    close(3);
  }
  pthread_condattr_t clock;
  pthread_condattr_init(&clock);
  pthread_condattr_setclock(&clock, CLOCK_MONOTONIC);
  pthread_cond_init(&heard, &clock);
  pthread_t thread;
  if (pthread_create(&thread, NULL, listen_for, NULL)) engine_fail("it could not start a thread");
  pthread_detach(thread);
}

// ── What it hears ────────────────────────────────────────────────────────

static void hear_pads(const uint8_t *bytes, size_t size) {
  struct said {
    uint32_t index, buttons;
    int16_t axes[ENGINE_PAD_AXES];
  } one;
  memset(pads, 0, sizeof pads);
  for (size_t at = 0; at + sizeof one <= size; at += sizeof one) {
    memcpy(&one, bytes + at, sizeof one);
    if (one.index >= ENGINE_PADS) continue;
    struct engine_pad *pad = &pads[one.index];
    pad->here = true;
    pad->buttons = one.buttons;
    memcpy(pad->axes, one.axes, sizeof pad->axes);
  }
}

static void hear(const struct message *said) {
  uint32_t word[7] = {0};
  float real[7] = {0};
  memcpy(word, said->bytes, said->size < sizeof word ? said->size : sizeof word);
  memcpy(real, word, sizeof real);
  switch (said->kind) {
    case HEAR_PAUSE:
    case HEAR_RESUME:
      paused = said->kind == HEAR_PAUSE;
      if (ears->paused) ears->paused(paused);
      break;
    case HEAR_SIZE:
      if (ears->size) ears->size(word[0], word[1]);
      break;
    case HEAR_KEY:
      if (ears->key) ears->key(word[0] != 0, word[1] != 0, word[2], word[3], word[4]);
      break;
    case HEAR_POINTER:
      if (ears->pointer) ears->pointer((int)word[0], (int)word[1], real[2], real[3], real[4], real[5]);
      break;
    case HEAR_WHEEL:
      if (ears->wheel) ears->wheel(real[0], real[1]);
      break;
    case HEAR_PADS:
      hear_pads(said->bytes, said->size);
      break;
    default:
      if (said->kind >= ENGINE_OWN && ears->own) ears->own(said->kind - ENGINE_OWN, said->bytes, said->size);
  }
}

bool engine_hear(void) {
  pthread_mutex_lock(&lock);
  struct message *next = first;
  first = NULL;
  last = &first;
  bool goes_on = !over;
  pthread_mutex_unlock(&lock);
  while (next) {
    struct message *said = next;
    next = said->next;
    hear(said);
    free(said);
  }
  return goes_on;
}

bool engine_wait(double until) {
  struct timespec at = {.tv_sec = (time_t)until, .tv_nsec = (long)((until - (double)(time_t)until) * 1e9)};
  pthread_mutex_lock(&lock);
  while (!first && !over)
    if (pthread_cond_timedwait(&heard, &lock, &at) == ETIMEDOUT) break;
  pthread_mutex_unlock(&lock);
  return engine_hear();
}

bool engine_paused(void) { return paused; }
const struct engine_pad *engine_pads(void) { return pads; }

double engine_now(void) {
  struct timespec now;
  clock_gettime(CLOCK_MONOTONIC, &now);
  return (double)now.tv_sec + (double)now.tv_nsec / 1e9;
}

// ── What it says ─────────────────────────────────────────────────────────

static void say(uint32_t kind, struct iovec *parts, int count) {
  uint32_t head[2] = {kind, 0};
  for (int part = 1; part < count; part++) head[1] += (uint32_t)parts[part].iov_len;
  parts[0] = (struct iovec){head, sizeof head};
  pthread_mutex_lock(&saying);
  while (count) {
    ssize_t wrote = writev(voice, parts, count);
    if (wrote < 0 && passes(voice, POLLOUT)) continue;
    if (wrote < 0) break;
    while (count && (size_t)wrote >= parts->iov_len) {
      wrote -= (ssize_t)parts->iov_len;
      parts++;
      count--;
    }
    if (count) {
      parts->iov_base = (uint8_t *)parts->iov_base + wrote;
      parts->iov_len -= (size_t)wrote;
    }
  }
  pthread_mutex_unlock(&saying);
}

void engine_say(uint32_t kind, const void *bytes, size_t size, const void *more, size_t more_size) {
  struct iovec parts[3] = {[1] = {(void *)bytes, size}, [2] = {(void *)more, more_size}};
  say(ENGINE_OWN + kind, parts, 3);
}

void engine_ready(void) {
  struct iovec parts[1];
  say(SAY_READY, parts, 1);
}

void engine_fail(const char *format, ...) {
  char text[512];
  va_list values;
  va_start(values, format);
  int size = vsnprintf(text, sizeof text, format, values);
  va_end(values);
  if (size < 0) size = 0;
  if ((size_t)size >= sizeof text) size = sizeof text - 1;
  struct iovec parts[2] = {[1] = {text, (size_t)size}};
  say(SAY_FAILED, parts, 2);
  _exit(1);
}

uint8_t *engine_picture(uint32_t width, uint32_t height) {
  if (!width || !height || (size_t)width * height > room / 4) return NULL;
  if (drawing < 0)
    for (int which = 0; which < PICTURES; which++)
      if (!atomic_load(&given[which])) {
        drawing = which;
        break;
      }
  if (drawing < 0) return NULL;
  drawing_width = width;
  drawing_height = height;
  return memory + (size_t)drawing * room;
}

void engine_show(float aspect) {
  if (drawing < 0) return;
  atomic_store(&given[drawing], true);
  uint32_t about[5] = {(uint32_t)drawing, (uint32_t)((size_t)drawing * room), drawing_width, drawing_height};
  memcpy(&about[4], &aspect, sizeof aspect);
  drawing = -1;
  struct iovec parts[2] = {[1] = {about, sizeof about}};
  say(SAY_PICTURE, parts, 2);
}

void engine_play(uint32_t rate, uint32_t channels, const int16_t *samples, size_t frames) {
  if (!frames) return;
  uint32_t about[2] = {rate, channels};
  struct iovec parts[3] = {
      [1] = {about, sizeof about}, [2] = {(void *)samples, frames * channels * sizeof *samples}};
  say(SAY_SOUND, parts, 3);
}

// ── Shut in ──────────────────────────────────────────────────────────────

/// What of Landlock the kernel has: 0 is nothing of it.
static int landlock_abi(void) {
#ifdef ENGINE_TEST_ABI
  return ENGINE_TEST_ABI;
#else
  long abi = syscall(SYS_landlock_create_ruleset, NULL, 0, LANDLOCK_CREATE_RULESET_VERSION);
  return abi < 0 ? 0 : (int)abi;
#endif
}

/// From this version on it can shut in every thread there is, not one alone.
#define EVERY_THREAD 8
#ifndef LANDLOCK_RESTRICT_SELF_TSYNC
#define LANDLOCK_RESTRICT_SELF_TSYNC (1u << 3)
#endif

/// Whether this thread is the only one (a folder has a link from each in it).
static bool one_thread(void) {
  struct stat threads;
  return stat("/proc/self/task", &threads) == 0 && threads.st_nlink == 3;
}

/// Lets files below `path` be used as `access` says.
static bool allow(int ruleset, const char *path, uint64_t access) {
  int folder = path ? open(path, O_PATH | O_DIRECTORY | O_CLOEXEC) : -1;
  // One that is not there has no files.
  if (folder < 0) return true;
  struct landlock_path_beneath_attr below = {.allowed_access = access, .parent_fd = folder};
  bool done = syscall(SYS_landlock_add_rule, ruleset, LANDLOCK_RULE_PATH_BENEATH, &below, 0) == 0;
  close(folder);
  return done;
}

/// Opens no file from here on, or only those below `readable`, to read, and
/// below `writable`. A right that is not named here is one it would have, so
/// all of those the kernel knows are.
static bool few_files(int abi, const char *readable, const char *writable) {
  const uint64_t reads = LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_READ_DIR;
  const uint64_t writes = LANDLOCK_ACCESS_FS_WRITE_FILE | LANDLOCK_ACCESS_FS_REMOVE_DIR |
                          LANDLOCK_ACCESS_FS_REMOVE_FILE | LANDLOCK_ACCESS_FS_MAKE_DIR |
                          LANDLOCK_ACCESS_FS_MAKE_REG | (abi >= 3 ? LANDLOCK_ACCESS_FS_TRUNCATE : 0);
  struct landlock_ruleset_attr rules = {
      .handled_access_fs = reads | writes | LANDLOCK_ACCESS_FS_EXECUTE | LANDLOCK_ACCESS_FS_MAKE_CHAR |
                           LANDLOCK_ACCESS_FS_MAKE_SOCK | LANDLOCK_ACCESS_FS_MAKE_FIFO |
                           LANDLOCK_ACCESS_FS_MAKE_BLOCK | LANDLOCK_ACCESS_FS_MAKE_SYM |
                           (abi >= 2 ? LANDLOCK_ACCESS_FS_REFER : 0) |
                           (abi >= 5 ? LANDLOCK_ACCESS_FS_IOCTL_DEV : 0),
      .handled_access_net = abi >= 4 ? LANDLOCK_ACCESS_NET_BIND_TCP | LANDLOCK_ACCESS_NET_CONNECT_TCP : 0,
      .scoped = abi >= 6 ? LANDLOCK_SCOPE_ABSTRACT_UNIX_SOCKET | LANDLOCK_SCOPE_SIGNAL : 0,
  };
  int ruleset = (int)syscall(SYS_landlock_create_ruleset, &rules, sizeof rules, 0);
  if (ruleset < 0) return false;
  bool done = allow(ruleset, readable, reads) && allow(ruleset, writable, reads | writes) &&
              syscall(SYS_landlock_restrict_self, ruleset,
                      abi >= EVERY_THREAD ? LANDLOCK_RESTRICT_SELF_TSYNC : 0) == 0;
  close(ruleset);
  return done;
}

/// Some that is refused anyway, for one that is not.
#define UNLESS(allowed, call) ((allowed) ? SYS_openat2 : (call))
#define REFUSE BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM)
#define DENY(call) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, call, 0, 1), REFUSE
/// The rest of `call` goes by its argument, of which only the low word matters.
#define BY_ARGUMENT(call, which, test, refused, passed) \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, call, 0, 4), \
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args) + (which) * sizeof(uint64_t)), \
      BPF_JUMP(BPF_JMP | (test) | BPF_K, refused, passed, !(passed)), REFUSE, \
      BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW)
/// Opens nothing to empty it, where `flags` are its argument `which`.
#define NOT_EMPTIED(call, which, emptied) BY_ARGUMENT(call, which, BPF_JSET, (emptied) ? 0 : O_TRUNC, 0)
/// Signals nobody but itself, whose number is `self`.
#define ONLY_ITSELF(call, self) BY_ARGUMENT(call, 0, BPF_JEQ, self, 1)
/// The same, where 0 is itself too.
#define ONLY_ITS_OWN(call, self) \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, call, 0, 5), \
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args)), \
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0, 2, 0), BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, self, 1, 0), REFUSE, \
      BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW)
/// A call this kernel does not have: the C library goes another way.
#define ABSENT BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | ENOSYS)

// Calls the C library's headers may not name yet, by their numbers, which are
// the same on both machines.
#define CALL_CLONE3 435
#define CALL_FCHMODAT2 452
#define CALL_SETXATTRAT 463
#define CALL_REMOVEXATTRAT 466
/// The newest that was looked at. What comes after it is not there.
#define NEWEST_CALL 468

#if defined __aarch64__
#define MACHINE AUDIT_ARCH_AARCH64
#elif defined __x86_64__
#define MACHINE AUDIT_ARCH_X86_64
#else
#error "engine_shut_in knows aarch64 and x86_64"
#endif

/// No network, no program, no other process, no shorter memory under the app's
/// feet (which would crash it as it reads a picture), nobody else's file made
/// open or shut (Landlock asks nothing there), and nothing the kernel has more
/// trouble with than an engine has use for. A new thread is one of its own. `open`: files may be
/// opened, with `write` made and removed, and with `empty` opened to be
/// emptied, as far as the rest lets it.
static bool few_calls(bool open, bool write, bool empty) {
  const uint32_t self = (uint32_t)getpid();
  struct sock_filter filter[] = {
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, arch)),
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, MACHINE, 1, 0),
      BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS),
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
#if defined __x86_64__
      // The same calls by other numbers (x32).
      BPF_JUMP(BPF_JMP | BPF_JGE | BPF_K, 0x40000000, 0, 1),
      BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS),
      DENY(SYS_chown), DENY(SYS_lchown), DENY(SYS_utime), DENY(SYS_utimes), DENY(SYS_futimesat),
      DENY(UNLESS(open, SYS_open)), DENY(UNLESS(write, SYS_creat)), DENY(SYS_fork), DENY(SYS_vfork),
      DENY(UNLESS(write, SYS_unlink)), DENY(UNLESS(write, SYS_rename)), DENY(UNLESS(write, SYS_mkdir)),
      DENY(UNLESS(write, SYS_rmdir)), DENY(SYS_chmod), DENY(SYS_symlink), DENY(SYS_link), DENY(SYS_mknod),
      NOT_EMPTIED(SYS_open, 1, empty),
#endif
      BPF_JUMP(BPF_JMP | BPF_JGT | BPF_K, NEWEST_CALL, 0, 1), ABSENT,
      // Its flags are in memory, where no filter looks: clone's are not.
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, CALL_CLONE3, 0, 1), ABSENT,
      DENY(CALL_FCHMODAT2), DENY(SYS_fchown), DENY(SYS_fchownat), DENY(SYS_utimensat),
      DENY(SYS_setxattr), DENY(SYS_lsetxattr), DENY(SYS_fsetxattr), DENY(CALL_SETXATTRAT),
      DENY(SYS_removexattr), DENY(SYS_lremovexattr), DENY(SYS_fremovexattr), DENY(CALL_REMOVEXATTRAT),
      DENY(UNLESS(open, SYS_openat)), DENY(SYS_openat2), DENY(SYS_open_by_handle_at),
      DENY(UNLESS(write, SYS_unlinkat)), DENY(UNLESS(write, SYS_renameat)), DENY(UNLESS(write, SYS_renameat2)),
      DENY(UNLESS(write, SYS_mkdirat)), DENY(SYS_fchmod), DENY(SYS_fchmodat), DENY(SYS_symlinkat),
      DENY(SYS_linkat), DENY(SYS_mknodat),
      DENY(SYS_truncate), DENY(SYS_ftruncate), DENY(SYS_fallocate),
      DENY(SYS_socket), DENY(SYS_socketpair), DENY(SYS_connect), DENY(SYS_bind), DENY(SYS_listen),
      DENY(SYS_accept), DENY(SYS_accept4), DENY(SYS_sendmsg), DENY(SYS_sendmmsg), DENY(SYS_sendto),
      DENY(SYS_execve), DENY(SYS_execveat), DENY(SYS_ptrace), DENY(SYS_process_vm_readv),
      DENY(SYS_process_vm_writev), DENY(SYS_pidfd_open), DENY(SYS_pidfd_getfd), DENY(SYS_kill), DENY(SYS_tkill),
      DENY(SYS_rt_sigqueueinfo), DENY(SYS_rt_tgsigqueueinfo), DENY(SYS_pidfd_send_signal),
      DENY(SYS_unshare), DENY(SYS_setns), DENY(SYS_mount), DENY(SYS_move_mount), DENY(SYS_fsopen),
      DENY(SYS_io_uring_setup), DENY(SYS_bpf), DENY(SYS_perf_event_open), DENY(SYS_userfaultfd),
      DENY(SYS_add_key), DENY(SYS_request_key), DENY(SYS_keyctl), DENY(SYS_memfd_create),
      DENY(SYS_shmget), DENY(SYS_shmat), DENY(SYS_shmctl), DENY(SYS_msgget), DENY(SYS_msgsnd), DENY(SYS_msgrcv),
      DENY(SYS_msgctl), DENY(SYS_semget), DENY(SYS_semop), DENY(SYS_semtimedop), DENY(SYS_semctl),
      NOT_EMPTIED(SYS_openat, 2, empty), ONLY_ITSELF(SYS_tgkill, self), ONLY_ITS_OWN(SYS_prlimit64, self),
      BY_ARGUMENT(SYS_clone, 0, BPF_JSET, CLONE_THREAD, 1),
      BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
  };
  struct sock_fprog program = {.len = sizeof filter / sizeof *filter, .filter = filter};
  return syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, SECCOMP_FILTER_FLAG_TSYNC, &program) == 0;
}

void engine_shut_in(const char *readable, const char *writable) {
  int abi = landlock_abi();
  // Its own folder would be every folder: Landlock is what tells them apart,
  // and before its third version an engine could empty any file.
  if (writable && abi < 3)
    engine_fail("This computer's Linux %s Landlock, without which this could reach all of your files",
                abi ? "has too old a" : "has no");
  bool all = abi >= EVERY_THREAD || one_thread();
  if (writable && !all) engine_fail("This computer's Linux has too old a Landlock to shut this in");
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0)) engine_fail("It could not be shut in: %s", strerror(errno));
  if (abi && !few_files(abi, readable, writable)) engine_fail("It could not be shut in: %s", strerror(errno));
  if (!few_calls(abi && all && (readable || writable), writable, writable))
    engine_fail("It could not be shut in: %s", strerror(errno));
}
