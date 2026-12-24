// How a program that reads what a stranger made is shut in: which files it may
// touch (Landlock), and the parts of a filter of the kernel's calls (seccomp).
// Shared by the engines, which shut themselves in once they are loaded
// (engine/engine.c), yore-keep, which shuts in what it starts, and yore-apart,
// which keeps it from sockets alone. Which calls there are is each one's own: an
// engine has no use for a socket or a program.
#pragma once
#include <errno.h>
#include <fcntl.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/landlock.h>
#include <linux/seccomp.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

// ── Files ────────────────────────────────────────────────────────────────

// What the headers of an older Linux do not name yet.
#ifndef LANDLOCK_ACCESS_FS_REFER
#define LANDLOCK_ACCESS_FS_REFER (1ULL << 13)
#endif
#ifndef LANDLOCK_ACCESS_FS_TRUNCATE
#define LANDLOCK_ACCESS_FS_TRUNCATE (1ULL << 14)
#endif
#ifndef LANDLOCK_ACCESS_FS_IOCTL_DEV
#define LANDLOCK_ACCESS_FS_IOCTL_DEV (1ULL << 15)
#endif
#ifndef LANDLOCK_RESTRICT_SELF_TSYNC
#define LANDLOCK_RESTRICT_SELF_TSYNC (1u << 3)
#endif

#define SHUT_IN_READS (LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_READ_DIR)
#define SHUT_IN_WRITES \
  (LANDLOCK_ACCESS_FS_WRITE_FILE | LANDLOCK_ACCESS_FS_REMOVE_DIR | LANDLOCK_ACCESS_FS_REMOVE_FILE | \
   LANDLOCK_ACCESS_FS_MAKE_DIR | LANDLOCK_ACCESS_FS_MAKE_REG | LANDLOCK_ACCESS_FS_TRUNCATE)
/// From this version on it can be kept from the abstract sockets of others.
#define SHUT_IN_SCOPES 6
/// From this version on every thread there is can be shut in, not one alone.
#define SHUT_IN_EVERY_THREAD 8

/// What of Landlock the kernel has: 0 is nothing of it.
static inline int shut_in_abi(void) {
#ifdef SHUT_IN_TEST_ABI
  return SHUT_IN_TEST_ABI;
#else
  long abi = syscall(SYS_landlock_create_ruleset, NULL, 0, LANDLOCK_CREATE_RULESET_VERSION);
  return abi < 0 ? 0 : (int)abi;
#endif
}

struct shut_in_path {
  /// A folder with all below it, or a file. Null, or one that is not there: none.
  const char *path;
  uint64_t access;
};

/// landlock_ruleset_attr as it is since Linux 6.12.
struct shut_in_rules {
  uint64_t files, network, scoped;
};

/// Connects to no abstract socket from here on but those of its own children; its
/// files are as they were. From `SHUT_IN_SCOPES` on, by one thread before there are
/// others. False, with `errno`, when it could not be done.
static inline bool shut_in_from_sockets(void) {
  const uint64_t ABSTRACT_SOCKETS = 1;
  const struct shut_in_rules rules = {.scoped = ABSTRACT_SOCKETS};
  int ruleset = (int)syscall(SYS_landlock_create_ruleset, &rules, sizeof rules, 0);
  if (ruleset < 0) return false;
  bool done = syscall(SYS_landlock_restrict_self, ruleset, 0) == 0;
  int why = errno;
  close(ruleset);
  errno = why;
  return done;
}

/// Opens no file from here on but those below `paths`, each as its `access`
/// says. False, with `errno`, when it could not be done.
static inline bool shut_in_files(int abi, const struct shut_in_path *paths, size_t count) {
  // A right that is not named here is one it would have, so all of those the
  // kernel knows are.
  const struct shut_in_rules rules = {
      .files = SHUT_IN_READS | (SHUT_IN_WRITES & ~LANDLOCK_ACCESS_FS_TRUNCATE) | LANDLOCK_ACCESS_FS_EXECUTE |
               LANDLOCK_ACCESS_FS_MAKE_CHAR | LANDLOCK_ACCESS_FS_MAKE_SOCK | LANDLOCK_ACCESS_FS_MAKE_FIFO |
               LANDLOCK_ACCESS_FS_MAKE_BLOCK | LANDLOCK_ACCESS_FS_MAKE_SYM |
               (abi >= 2 ? LANDLOCK_ACCESS_FS_REFER : 0) | (abi >= 3 ? LANDLOCK_ACCESS_FS_TRUNCATE : 0) |
               (abi >= 5 ? LANDLOCK_ACCESS_FS_IOCTL_DEV : 0),
      // TCP: neither listens nor calls.
      .network = abi >= 4 ? 3 : 0,
      // No program outside: neither its abstract sockets nor a signal.
      .scoped = abi >= SHUT_IN_SCOPES ? 3 : 0,
  };
  int ruleset = (int)syscall(SYS_landlock_create_ruleset, &rules, sizeof rules, 0);
  if (ruleset < 0) return false;
  bool done = true;
  for (size_t i = 0; done && i < count; i++) {
    int opened = paths[i].path ? open(paths[i].path, O_PATH | O_CLOEXEC) : -1;
    if (opened < 0) continue;
    struct landlock_path_beneath_attr below = {.allowed_access = paths[i].access & rules.files, .parent_fd = opened};
    struct stat about;
    if (fstat(opened, &about) == 0 && !S_ISDIR(about.st_mode))
      below.allowed_access &= LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_EXECUTE;
    done = syscall(SYS_landlock_add_rule, ruleset, LANDLOCK_RULE_PATH_BENEATH, &below, 0) == 0;
    close(opened);
  }
  done = done && syscall(SYS_landlock_restrict_self, ruleset,
                         abi >= SHUT_IN_EVERY_THREAD ? LANDLOCK_RESTRICT_SELF_TSYNC : 0) == 0;
  int why = errno;
  close(ruleset);
  errno = why;
  return done;
}

// ── Calls ────────────────────────────────────────────────────────────────

#if defined __aarch64__
#define SHUT_IN_MACHINE AUDIT_ARCH_AARCH64
#elif defined __x86_64__
#define SHUT_IN_MACHINE AUDIT_ARCH_X86_64
#else
#error "shut-in.h knows aarch64 and x86_64"
#endif

#define ANSWER(what) BPF_STMT(BPF_RET | BPF_K, what)
#define PASS ANSWER(SECCOMP_RET_ALLOW)
#define REFUSE ANSWER(SECCOMP_RET_ERRNO | EPERM)
/// As on a kernel that does not have it: the C library goes another way.
#define ABSENT ANSWER(SECCOMP_RET_ERRNO | ENOSYS)
#define DIE ANSWER(SECCOMP_RET_KILL_PROCESS)
/// Loads the call's argument `which`, of which only the low word matters.
#define ARGUMENT(which) \
  BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args) + (which) * sizeof(uint64_t))
/// Goes on with the next where the loaded word is as `test` says, else past
/// `skipped` more.
#define IF(test, value, skipped) BPF_JUMP(BPF_JMP | (test) | BPF_K, value, 0, skipped)
#define UNLESS(test, value, skipped) BPF_JUMP(BPF_JMP | (test) | BPF_K, value, skipped, 0)
/// The next `size` are `call`'s own, and end with an answer.
#define ON(call, size) IF(BPF_JEQ, call, size)

/// How every filter begins: the calls of this machine, by their numbers.
#if defined __x86_64__
// The same calls have other numbers too (x32).
#define SHUT_IN_OTHER_NUMBERS IF(BPF_JGE, 0x40000000, 1), DIE,
#else
#define SHUT_IN_OTHER_NUMBERS
#endif
#define SHUT_IN_BEGIN \
  BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, arch)), \
      UNLESS(BPF_JEQ, SHUT_IN_MACHINE, 1), DIE, \
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)), SHUT_IN_OTHER_NUMBERS
/// The rest of `call` goes by its argument: refused where it is as `test` says.
#define REFUSE_IF(call, which, test, value) ON(call, 4), ARGUMENT(which), IF(test, value, 1), REFUSE, PASS
#define PASS_IF(call, which, test, value) ON(call, 4), ARGUMENT(which), IF(test, value, 1), PASS, REFUSE
/// The rest of `call` is for this process, whose number is `self`, or 0.
#define ONLY_ITS_OWN(call, self) \
  ON(call, 5), ARGUMENT(0), UNLESS(BPF_JEQ, 0, 2), UNLESS(BPF_JEQ, self, 1), REFUSE, PASS

/// Lets the calls through as `filter` says from here on, in every thread.
static inline bool shut_in_calls(const struct sock_filter *filter, size_t count) {
  const struct sock_fprog program = {.len = (unsigned short)count, .filter = (struct sock_filter *)filter};
  return syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, SECCOMP_FILTER_FLAG_TSYNC, &program) == 0;
}
