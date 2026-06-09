/* wasi_sh_stubs.c — the POSIX process/identity surface busybox ash references
 * that wasi-libc doesn't provide. M1: sensible stubs so ash links and its REPL
 * + builtins run; real fd/pipe/spawn routing is the cb_spawn host import (M2). */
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

/* WASI fds are capabilities — no true dup/pipe. M1 stubs (M2 routes fds via
 * the cb_spawn host import). dup2(x,x) is a harmless success. */
int dup2(int oldfd, int newfd) { if (oldfd == newfd) return newfd; errno = ENOSYS; return -1; }
int pipe(int fds[2]) { (void)fds; errno = ENOSYS; return -1; }

/* Signals are out-of-band (the terminal delivers ^C via worker.terminate), so
 * ash's handler installs are no-ops. */
int sigaction(int sig, const struct sigaction *act, struct sigaction *old) { (void)sig; (void)act; (void)old; return 0; }
int sigprocmask(int how, const sigset_t *set, sigset_t *old) { (void)how; (void)set; (void)old; return 0; }
int sigfillset(sigset_t *set) { (void)set; return 0; }

/* --- process spawn trio: M1 stubs; M2 replaces these with cb_spawn routing - */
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

/* No real termios; pretend a cooked tty (the JS line-discipline owns the tty). */
int tcgetattr(int fd, struct termios *t) { (void)fd; memset(t, 0, sizeof(*t)); return 0; }
int tcsetattr(int fd, int a, const struct termios *t) { (void)fd; (void)a; (void)t; return 0; }

/* supplementary groups: none under WASI */
int getgroups(int size, gid_t list[]) { (void)size; (void)list; return 0; }
