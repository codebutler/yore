/* wasi_sh_stubs.c — the POSIX process/identity surface busybox ash references
 * that wasi-libc doesn't provide. M1: sensible stubs so ash links and its REPL
 * + builtins run; real fd/pipe/spawn routing is the yore_spawn host import (M2). */
#include <errno.h>
#include <unistd.h>
#include <sys/types.h>
#include <pwd.h>
#include <signal.h>

/* No users/groups under WASI — report a stable non-root identity. */
uid_t getuid(void)  { return 1000; }
uid_t geteuid(void) { return 1000; }
gid_t getgid(void)  { return 1000; }
gid_t getegid(void) { return 1000; }
pid_t getppid(void) { return 1; }
struct passwd *getpwnam(const char *name) { (void)name; return 0; }
mode_t umask(mode_t m) { (void)m; return 022; }

/* M3: dup2 implemented via WASI fd_renumber (patched in wasi.mjs to copy
 * rather than move, and to allow an empty target slot).  This lets ash set up
 * redirections for both builtin and external commands.
 * fd_renumber(old, new) — copies old→new, closes any existing new; keeps old. */
#include <wasi/api.h>  /* __wasi_errno_t, __wasi_fd_t, __wasi_fd_renumber */

/* ash calls dup/copyfd to save fds before redirection, always requesting a
 * slot >= MOVED_FDS (10).  We allocate from 500 upward so as not to collide
 * with the WASI shim's path_open allocator, which uses fds.push() and grows
 * the array from slot 5 upward.  ash closes saved fds immediately after the
 * redirect (via dup2+close), so we rarely occupy more than a few at a time.
 * Wraps at 520 (well above what ash ever needs; 500..519 = 20 slots). */
static int _next_dup_slot = 500;

int dup(int oldfd) {
    int slot = _next_dup_slot;
    _next_dup_slot = (slot >= 519) ? 500 : slot + 1;
    if (__wasi_fd_renumber((__wasi_fd_t)oldfd, (__wasi_fd_t)slot) == 0) return slot;
    errno = EMFILE;
    return -1;
}

int dup2(int oldfd, int newfd) {
    if (oldfd == newfd) return newfd;
    /* Use WASI fd_renumber which (post-patch) copies old→new without destroying old. */
    __wasi_errno_t r = __wasi_fd_renumber((__wasi_fd_t)oldfd, (__wasi_fd_t)newfd);
    if (r != 0) { errno = EBADF; return -1; }
    return newfd;
}

int pipe(int fds[2]) { (void)fds; errno = ENOSYS; return -1; }

/* fcntl: handle F_DUPFD / F_DUPFD_CLOEXEC so ash's copyfd() works.
 * All other fcntl ops (F_GETFD/F_SETFD/F_GETFL/F_SETFL) fall through to
 * wasi-libc's implementation.  We MUST define this symbol here so that
 * wasm-ld selects our version rather than wasi-libc's (archive lookup stops
 * once a strong symbol is found in an object file listed earlier on the
 * command line). */
#include <stdarg.h>
#include <fcntl.h>

/* wasi-libc's F_DUPFD_CLOEXEC is not in its own fcntl.h; BusyBox gets it
 * from the host headers (1030 on Linux).  Our wasi_extra.h defines F_DUPFD=0;
 * declare F_DUPFD_CLOEXEC to the same value so the branch is taken correctly. */
#ifndef F_DUPFD_CLOEXEC
#define F_DUPFD_CLOEXEC F_DUPFD  /* both map to our dup-via-fd_renumber path */
#endif

/* Forward-declare wasi-libc's fcntl so we can delegate non-dup ops to it. */
int __wasi_libc_fcntl(int fd, int cmd, ...);

int fcntl(int fd, int cmd, ...) {
    va_list ap;
    va_start(ap, cmd);
    int arg = va_arg(ap, int);
    va_end(ap);
    if (cmd == F_DUPFD || cmd == F_DUPFD_CLOEXEC) {
        /* F_DUPFD(minfd): return first available fd >= minfd pointing at same
         * underlying file as fd.  ash always passes MOVED_FDS=10 as minfd;
         * use our sequential allocator (starts at 32) which is above that. */
        (void)arg; /* minfd hint ignored; our allocator picks the slot */
        return dup(fd);
    }
    /* For all other fcntl ops, call wasi-libc via the standard syscall path.
     * Since we've replaced the symbol, we must re-implement the others
     * ourselves.  The only ones ash uses are F_GETFD/F_SETFD (close-on-exec):
     * WASI has no exec, so these are no-ops returning 0/FD_CLOEXEC. */
    if (cmd == F_GETFD) return 1; /* FD_CLOEXEC */
    if (cmd == F_SETFD) return 0; /* accept any flags, ignore */
    if (cmd == F_GETFL) return O_RDWR; /* pretend RDWR for any fd */
    if (cmd == F_SETFL) return 0; /* accept any flags, ignore */
    errno = EINVAL;
    return -1;
}

/* Signals are out-of-band (the terminal delivers ^C via worker.terminate), so
 * ash's handler installs are no-ops. */
int sigaction(int sig, const struct sigaction *act, struct sigaction *old) { (void)sig; (void)act; (void)old; return 0; }
int sigprocmask(int how, const sigset_t *set, sigset_t *old) { (void)how; (void)set; (void)old; return 0; }
int sigfillset(sigset_t *set) { (void)set; return 0; }

/* --- process spawn trio: M1 stubs; M2 replaces these with yore_spawn routing - */
#include <string.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <termios.h>
pid_t fork(void) { errno = ENOSYS; return -1; }
int execve(const char *p, char *const a[], char *const e[]) { (void)p; (void)a; (void)e; errno = ENOSYS; return -1; }
pid_t waitpid(pid_t pid, int *status, int opts) { (void)pid; (void)status; (void)opts; errno = ECHILD; return -1; }

/* ulimit: report unlimited, ignore sets. */
int getrlimit(int r, struct rlimit *l) { (void)r; l->rlim_cur = l->rlim_max = RLIM_INFINITY; return 0; }
int setrlimit(int r, const struct rlimit *l) { (void)r; (void)l; return 0; }

/* signals out-of-band → suspend just "returns interrupted". */
int sigsuspend(const sigset_t *m) { (void)m; errno = EINTR; return -1; }

/* No real termios; pretend a cooked tty (the JS line-discipline owns the tty).
 * The terminal already delivers raw keystrokes to external applets (vi/telnet),
 * so cfmakeraw + tcsetattr are intentional no-ops — same as before telnet.
 * Weak: sh.wasm's yore_spawn.c defines the real ones its line editor needs. */
__attribute__((weak)) int tcgetattr(int fd, struct termios *t) { (void)fd; memset(t, 0, sizeof(*t)); return 0; }
__attribute__((weak)) int tcsetattr(int fd, int a, const struct termios *t) { (void)fd; (void)a; (void)t; return 0; }
__attribute__((weak)) void cfmakeraw(struct termios *t) { (void)t; }

/* supplementary groups: none under WASI */
int getgroups(int size, gid_t list[]) { (void)size; (void)list; return 0; }
