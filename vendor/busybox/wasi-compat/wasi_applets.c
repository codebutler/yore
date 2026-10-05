/* Additional WASI compatibility for the default-enabled applet build.
 * Unsupported operations return errors, never pretend to change the host. */
#include <errno.h>
#include <fcntl.h>
#include <netdb.h>
#include <signal.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <time.h>
#include <unistd.h>
#include <wasi/api.h>

int chown(const char *p, uid_t u, gid_t g) { (void)p; (void)u; (void)g; errno = ENOTSUP; return -1; }
int lchown(const char *p, uid_t u, gid_t g) { return chown(p, u, g); }
int mknod(const char *p, mode_t m, dev_t d) { (void)p; (void)m; (void)d; errno = ENOTSUP; return -1; }
pid_t wait(int *status) { (void)status; errno = ECHILD; return -1; }
int clock_settime(clockid_t c, const struct timespec *t) { (void)c; (void)t; errno = ENOTSUP; return -1; }
int sched_getaffinity(pid_t p, size_t n, void *mask) { (void)p; (void)n; (void)mask; errno = ENOSYS; return -1; }
/* wasi-libc uses UTC and has no timezone database. */
void tzset(void) {}
/* Signals are delivered by the host worker, not POSIX signal masks. */
int sigemptyset(sigset_t *s) { memset(s, 0, sizeof(*s)); return 0; }
int sigaddset(sigset_t *s, int n) { (void)s; (void)n; errno = ENOTSUP; return -1; }
struct servent *getservbyport(int port, const char *proto) { (void)port; (void)proto; return NULL; }
int ttyname_r(int fd, char *buf, size_t size) {
    if (!isatty(fd)) return ENOTTY;
    if (size < sizeof("/dev/tty")) return ERANGE;
    memcpy(buf, "/dev/tty", sizeof("/dev/tty"));
    return 0;
}

/* mktemp (-u) and mkdtemp use WASI entropy; mkdir is atomic against collisions. */
static char *temp_name(char *name, int directory) {
    size_t len = strlen(name);
    if (len < 6 || strcmp(name + len - 6, "XXXXXX")) { errno = EINVAL; return NULL; }
    for (int attempt = 0; attempt < 256; attempt++) {
        unsigned char random[6];
        if (__wasi_random_get(random, sizeof(random))) { errno = EIO; return NULL; }
        const char chars[] = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
        for (int i = 0; i < 6; i++) name[len - 6 + i] = chars[random[i] % 62];
        if (directory) {
            if (mkdir(name, 0700) == 0) return name;
            if (errno != EEXIST) return NULL;
        } else {
            struct stat st;
            if (lstat(name, &st) < 0 && errno == ENOENT) return name;
        }
    }
    errno = EEXIST;
    return NULL;
}
char *mkdtemp(char *name) { return temp_name(name, 1); }
char *mktemp(char *name) { if (!temp_name(name, 0)) name[0] = 0; return name; }

/* musl stdio flushes through writev. Route every iovec through the same
 * fd/socket bridge as write(), preserving short writes and partial errors. */
#include <limits.h>
#include <sys/uio.h>
extern ssize_t __wrap_write(int fd, const void *buf, size_t size);
ssize_t __wrap_writev(int fd, const struct iovec *iov, int count) {
    if (count < 0 || count > IOV_MAX) { errno = EINVAL; return -1; }
    size_t size = 0;
    for (int i = 0; i < count; i++) {
        if (iov[i].iov_len > SSIZE_MAX - size) { errno = EINVAL; return -1; }
        size += iov[i].iov_len;
    }
    ssize_t total = 0;
    for (int i = 0; i < count; i++) {
        if (!iov[i].iov_len) continue;
        ssize_t n = __wrap_write(fd, iov[i].iov_base, iov[i].iov_len);
        if (n < 0) return total ? total : -1;
        total += n;
        if ((size_t)n < iov[i].iov_len) break;
    }
    return total;
}

/* BusyBox's common libbb boundary already means "run a child and wait".
 * Adapt that boundary at link time; no xargs/find/mv/patch source edits and
 * no emulated vfork/PIDs. The same host import is usable by other WASI ports.
 * Return libbb's exit status or -1/errno on launch failure. */
__attribute__((import_module("yore"), import_name("run_command")))
extern int yore_run_command(char **argv, char **envp, const char *cwd);
extern char **environ;
int __wrap_spawn_and_wait(char **argv) {
    char *cwd = getcwd(NULL, 0);
    if (!cwd) return -1;
    fflush(NULL);
    int status = yore_run_command(argv, environ, cwd);
    free(cwd);
    if (status < 0) { errno = -status; return -1; }
    return status;
}

/* execvp replaces the current command: run the fresh image, then exit without
 * invoking the old image's atexit handlers. Failed lookup returns errno. */
int execvp(const char *path, char *const argv[]) {
    if (!argv || !argv[0] || strcmp(path, argv[0])) { errno = ENOTSUP; return -1; }
    int status = __wrap_spawn_and_wait((char **)argv);
    if (status < 0) return -1;
    _Exit(status);
}

/* WASI has no cwd syscall: libc owns cwd. Resolve an open directory through
 * the host's descriptor table, then let libc perform the normal chdir. */
__attribute__((import_module("yore"), import_name("fd_path")))
extern int yore_fd_path(int fd, char *buf, size_t size);
int fchdir(int fd) {
    size_t size = 256;
    for (;;) {
        char *path = malloc(size);
        if (!path) { errno = ENOMEM; return -1; }
        int result = yore_fd_path(fd, path, size);
        if (result >= 0) {
            result = chdir(path);
            int error = errno;
            free(path);
            errno = error;
            return result;
        }
        free(path);
        if (result != -ERANGE) { errno = -result; return -1; }
        if (size > SIZE_MAX / 2) { errno = ENOMEM; return -1; }
        size *= 2;
    }
}
