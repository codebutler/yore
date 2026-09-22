/* POSIX + tty shims vim needs that wasi-libc doesn't provide. poll/ioctl
 * reuse the same yore host imports busybox vi already uses, so arrow keys
 * and live resize work on the existing TUI ABI. */
#include <errno.h>
#include <grp.h>
#include <poll.h>
#include <pwd.h>
#include <sys/stat.h>
#include <wasi/api.h>
#include <signal.h>
#include <stdarg.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>

__attribute__((import_module("yore"), import_name("poll_stdin")))
extern int yore_poll_stdin(void);

__attribute__((import_module("yore"), import_name("get_winsize")))
extern int yore_get_winsize(void);

__attribute__((constructor))
static void wasi_chdir_pwd(void) {
  const char *pwd = getenv("PWD");
  if (pwd && pwd[0]) (void)chdir(pwd);
}

int poll(struct pollfd *fds, nfds_t nfds, int timeout) {
  int ready = (timeout < 0 || timeout > 100) ? 1 : yore_poll_stdin();
  if (!fds) return 0;
  for (nfds_t i = 0; i < nfds; i++) fds[i].revents = ready ? (fds[i].events & POLLIN) : 0;
  return ready ? (int)nfds : 0;
}

int ioctl(int fd, int request, ...) {
  (void)fd;
  if (request == TIOCGWINSZ) {
    va_list ap;
    va_start(ap, request);
    struct winsize *ws = va_arg(ap, struct winsize *);
    va_end(ap);
    int packed = yore_get_winsize();
    if (packed <= 0) { errno = ENOTTY; return -1; }
    ws->ws_col = (packed >> 16) & 0xffff;
    ws->ws_row = packed & 0xffff;
    ws->ws_xpixel = ws->ws_ypixel = 0;
    return 0;
  }
  errno = ENOTTY;
  return -1;
}

int tcgetattr(int fd, struct termios *t) { (void)fd; memset(t, 0, sizeof(*t)); return 0; }
int tcsetattr(int fd, int a, const struct termios *t) { (void)fd; (void)a; (void)t; return 0; }
void cfmakeraw(struct termios *t) { (void)t; }
int tcflush(int fd, int q) { (void)fd; (void)q; return 0; }
int tcflow(int fd, int a) { (void)fd; (void)a; return 0; }
int tcdrain(int fd) { (void)fd; return 0; }
int tcsendbreak(int fd, int d) { (void)fd; (void)d; return 0; }
speed_t cfgetispeed(const struct termios *t) { (void)t; return B9600; }
speed_t cfgetospeed(const struct termios *t) { (void)t; return B9600; }
int cfsetispeed(struct termios *t, speed_t s) { (void)t; (void)s; return 0; }
int cfsetospeed(struct termios *t, speed_t s) { (void)t; (void)s; return 0; }
pid_t tcgetpgrp(int fd) { (void)fd; return 1; }
int tcsetpgrp(int fd, pid_t p) { (void)fd; (void)p; return 0; }

uid_t getuid(void)  { return 1000; }
uid_t geteuid(void) { return 1000; }
gid_t getgid(void)  { return 1000; }
gid_t getegid(void) { return 1000; }
pid_t getppid(void) { return 1; }
mode_t umask(mode_t m) { (void)m; return 022; }
int getgroups(int size, gid_t list[]) { (void)size; (void)list; return 0; }

static struct passwd kUser = {
  .pw_name = "user",
  .pw_passwd = "",
  .pw_uid = 1000,
  .pw_gid = 1000,
  .pw_gecos = "user",
  .pw_dir = "/Home",
  .pw_shell = "/bin/sh",
};
static struct group kGroup = {
  .gr_name = "user",
  .gr_passwd = "",
  .gr_gid = 1000,
  .gr_mem = 0,
};
struct group *getgrnam(const char *name) { (void)name; return &kGroup; }
struct group *getgrgid(gid_t gid) { (void)gid; return &kGroup; }

struct passwd *getpwnam(const char *name) { (void)name; return &kUser; }
struct passwd *getpwuid(uid_t uid) { (void)uid; return &kUser; }
struct passwd *getpwent(void) { return 0; }
void setpwent(void) {}
void endpwent(void) {}

int sigaction(int sig, const struct sigaction *act, struct sigaction *old) {
  (void)sig; (void)act; (void)old; return 0;
}
int sigprocmask(int how, const sigset_t *set, sigset_t *old) {
  (void)how; (void)set; (void)old; return 0;
}
int sigemptyset(sigset_t *set) { if (set) memset(set, 0, sizeof(*set)); return 0; }
int sigfillset(sigset_t *set) { (void)set; return 0; }
int sigaddset(sigset_t *set, int sig) { (void)set; (void)sig; return 0; }
int sigdelset(sigset_t *set, int sig) { (void)set; (void)sig; return 0; }
int sigismember(const sigset_t *set, int sig) { (void)set; (void)sig; return 0; }
int sigsuspend(const sigset_t *m) { (void)m; errno = EINTR; return -1; }
int sigpending(sigset_t *set) { (void)set; return 0; }
unsigned alarm(unsigned s) { (void)s; return 0; }
int kill(pid_t pid, int sig) { (void)pid; (void)sig; errno = ENOSYS; return -1; }

pid_t fork(void) { errno = ENOSYS; return -1; }
int execve(const char *p, char *const a[], char *const e[]) {
  (void)p; (void)a; (void)e; errno = ENOSYS; return -1;
}
int execvp(const char *p, char *const a[]) { (void)p; (void)a; errno = ENOSYS; return -1; }
int execl(const char *p, const char *a, ...) { (void)p; (void)a; errno = ENOSYS; return -1; }
int execlp(const char *p, const char *a, ...) { (void)p; (void)a; errno = ENOSYS; return -1; }
pid_t wait(int *status) { (void)status; errno = ECHILD; return -1; }
pid_t waitpid(pid_t pid, int *status, int opts) {
  (void)pid; (void)status; (void)opts; errno = ECHILD; return -1;
}
int system(const char *cmd) { (void)cmd; errno = ENOSYS; return -1; }
FILE *popen(const char *c, const char *t) { (void)c; (void)t; errno = ENOSYS; return 0; }
int pclose(FILE *f) { (void)f; errno = ENOSYS; return -1; }
int pipe(int fds[2]) { (void)fds; errno = ENOSYS; return -1; }
int dup(int oldfd) {
  /* WASI has no dup; reserve a high slot and copy via fd_renumber. */
  static int next = 80;
  int slot = next++;
  if (next > 99) next = 80;
  if (__wasi_fd_renumber((__wasi_fd_t)oldfd, (__wasi_fd_t)slot) == 0) return slot;
  errno = EMFILE;
  return -1;
}
int dup2(int oldfd, int newfd) {
  if (oldfd == newfd) return newfd;
  if (__wasi_fd_renumber((__wasi_fd_t)oldfd, (__wasi_fd_t)newfd) != 0) {
    errno = EBADF;
    return -1;
  }
  return newfd;
}
int chown(const char *p, uid_t u, gid_t g) { (void)p; (void)u; (void)g; return 0; }
int fchown(int fd, uid_t u, gid_t g) { (void)fd; (void)u; (void)g; return 0; }
int lchown(const char *p, uid_t u, gid_t g) { (void)p; (void)u; (void)g; return 0; }

#ifndef RLIM_INFINITY
#define RLIM_INFINITY (~(rlim_t)0)
#endif
int getrlimit(int r, struct rlimit *l) {
  (void)r;
  if (l) l->rlim_cur = l->rlim_max = RLIM_INFINITY;
  return 0;
}
int setrlimit(int r, const struct rlimit *l) { (void)r; (void)l; return 0; }
int setitimer(int which, const struct itimerval *n, struct itimerval *o) {
  (void)which;
  (void)n;
  if (o) memset(o, 0, sizeof(*o));
  return 0;
}

/* wasi-libc's filestat→st_mode has no write bit, so Vim marks every file
 * readonly. OR 0222 onto a successful stat so `:w` works; the VFS still
 * rejects real EROFS paths. musl on wasi-sdk 25 redirects stat/lstat/fstat
 * to the *_time64 names (`__REDIR`), so wrapping the POSIX names is a no-op
 * — wrap both. */
int __real_stat(const char *, struct stat *);
int __real_lstat(const char *, struct stat *);
int __real_fstat(int, struct stat *);
int __real___stat_time64(const char *, struct stat *);
int __real___lstat_time64(const char *, struct stat *);
int __real___fstat_time64(int, struct stat *);
static int with_write_bit(int r, struct stat *st) {
  if (r == 0 && st) st->st_mode |= 0222;
  return r;
}
int __wrap_stat(const char *p, struct stat *st) { return with_write_bit(__real_stat(p, st), st); }
int __wrap_lstat(const char *p, struct stat *st) { return with_write_bit(__real_lstat(p, st), st); }
int __wrap_fstat(int fd, struct stat *st) { return with_write_bit(__real_fstat(fd, st), st); }
int __wrap___stat_time64(const char *p, struct stat *st) { return with_write_bit(__real___stat_time64(p, st), st); }
int __wrap___lstat_time64(const char *p, struct stat *st) { return with_write_bit(__real___lstat_time64(p, st), st); }
int __wrap___fstat_time64(int fd, struct stat *st) { return with_write_bit(__real___fstat_time64(fd, st), st); }

void *dlopen(const char *p, int f) { (void)p; (void)f; return 0; }
void *dlsym(void *h, const char *s) { (void)h; (void)s; return 0; }
int dlclose(void *h) { (void)h; return 0; }
char *dlerror(void) { return (char *)"dlopen unavailable"; }
