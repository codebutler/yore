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
#include <wasi/libc.h>
#include <stdarg.h>

int chown(const char *p, uid_t u, gid_t g) { (void)p; (void)u; (void)g; errno = ENOTSUP; return -1; }
int lchown(const char *p, uid_t u, gid_t g) { return chown(p, u, g); }
int mknod(const char *p, mode_t m, dev_t d) { (void)p; (void)m; (void)d; errno = ENOTSUP; return -1; }
pid_t wait(int *status) { (void)status; errno = ECHILD; return -1; }
int clock_settime(clockid_t c, const struct timespec *t) { (void)c; (void)t; errno = ENOTSUP; return -1; }
pid_t vfork(void) { errno = ENOSYS; return -1; }
/* alarm has no usable failure return, and ignoring it can remove a timeout.
 * Reject a reached timer-dependent path visibly instead of faking delivery. */
unsigned alarm(unsigned seconds) {
    (void)seconds;
    fputs("alarm: asynchronous signal timers are unsupported\n", stderr);
    exit(1);
}
__attribute__((import_module("yore"), import_name("sync")))
extern int yore_sync(void);
void sync(void) {
    int error = yore_sync();
    if (error) { errno = error; perror("sync"); exit(1); }
}

/* A POSIX program may use fd 3 as scratch. Keep libc's directory capabilities
 * alive when dup2 replaces a preopen, updating libc's own pathname registry. */
extern int __real_dup2(int oldfd, int newfd);
int __wrap_dup2(int oldfd, int newfd) {
    __wasi_fdstat_t stat;
    __wasi_errno_t error = __wasi_fd_fdstat_get(oldfd, &stat);
    if (error) { errno = error; return -1; }
    if (oldfd == newfd) return newfd;
    __wasi_prestat_t preopen;
    if (__wasi_fd_prestat_get(newfd, &preopen) == 0) {
        int spare;
        for (spare = 1024; spare < 4096; spare++)
            if (__wasi_fd_fdstat_get(spare, &stat) == __WASI_ERRNO_BADF) break;
        if (spare == 4096) { errno = EMFILE; return -1; }
        size_t length = preopen.u.dir.pr_name_len;
        char *prefix = malloc(length + 1);
        if (!prefix) { errno = ENOMEM; return -1; }
        error = __wasi_fd_prestat_dir_name(newfd, (unsigned char *)prefix, length);
        prefix[length] = 0;
        if (error) { free(prefix); errno = error; return -1; }
        int moved = __wasilibc_fd_renumber(newfd, spare);
        if (moved == 0) moved = __wasilibc_register_preopened_fd(spare, prefix);
        free(prefix);
        if (moved < 0) return -1;
    }
    return __real_dup2(oldfd, newfd);
}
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
int execlp(const char *path, const char *first, ...) {
    va_list args;
    size_t count = 1;
    va_start(args, first);
    while (va_arg(args, const char *)) count++;
    va_end(args);
    char **argv = malloc((count + 1) * sizeof(*argv));
    if (!argv) { errno = ENOMEM; return -1; }
    argv[0] = (char *)first;
    va_start(args, first);
    for (size_t i = 1; i <= count; i++) argv[i] = va_arg(args, char *);
    va_end(args);
    int result = execvp(path, argv);
    int error = errno;
    free(argv);
    errno = error;
    return result;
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

/* Portable mount-table reader. This opens only the requested ordinary file;
 * absence of a table is reported normally, never synthesized as host mounts. */
#include <mntent.h>
FILE *setmntent(const char *path, const char *mode) { return fopen(path, mode); }
int endmntent(FILE *file) { if (file) fclose(file); return 1; }
static void unescape_mount_field(char *field) {
    char *out = field;
    for (char *p = field; *p; p++) {
        if (*p == '\\' && p[1] >= '0' && p[1] <= '7'
            && p[2] >= '0' && p[2] <= '7' && p[3] >= '0' && p[3] <= '7') {
            *out++ = (p[1]-'0')*64 + (p[2]-'0')*8 + p[3]-'0';
            p += 3;
        } else *out++ = *p;
    }
    *out = 0;
}
struct mntent *getmntent(FILE *file) {
    static char *line;
    static size_t capacity;
    static struct mntent entry;
    while (getline(&line, &capacity, file) >= 0) {
        char *state, *fields[6];
        char *token = strtok_r(line, " \t\r\n", &state);
        if (!token || token[0] == '#') continue;
        int count = 0;
        while (token && count < 6) {
            fields[count++] = token;
            token = strtok_r(NULL, " \t\r\n", &state);
        }
        if (count < 4) continue;
        for (int i = 0; i < 4; i++) unescape_mount_field(fields[i]);
        entry = (struct mntent){fields[0], fields[1], fields[2], fields[3],
            count > 4 ? atoi(fields[4]) : 0, count > 5 ? atoi(fields[5]) : 0};
        return &entry;
    }
    return NULL;
}
