/* yore_spawn.c — ash's bridge to the host process spawner (#91 option B).
 * ash calls yore_spawn(argv) for any command it doesn't recognize (CMDUNKNOWN).
 * We marshal argv into a NUL-separated buffer and call the blocking `yore.spawn`
 * wasm import; the worker services it over the futex SAB (OP.SPAWN): the main
 * thread runs the applet via the kernel runner, bridges its stdio to the
 * terminal, and returns the exit code.
 *
 * yore_spawn_pipeline (M2b) handles pipelines of external commands.
 * The pipeline buffer format (for N stages):
 *   [NUL-terminated cwd]
 *   [int32 nstages]
 *   for each stage:
 *     [int32 argc] [NUL-terminated arg0] [NUL-terminated arg1] ...
 * All integers are little-endian 32-bit (wasm32 is LE).
 *
 * yore_spawn_redirect (M3a) handles a single external command with redirections.
 * Buffer format:
 *   [NUL-terminated cwd]
 *   [int32 argc][int32 nredirs]
 *   [NUL-terminated argv strings...]
 *   for each redir:
 *     [int32 fd][int32 op][NUL-terminated path]
 *   fd: 0=stdin, 1=stdout, 2=stderr (or any fd)
 *   op: 0=truncate write (>), 1=append write (>>), 2=read (<)
 *
 * yore_spawn_capture (M3b) runs a single external command and captures its
 * stdout into a caller-supplied buffer.  Returns bytes written (>= 0) or
 * -1 on error.  The host writes the captured stdout directly into the SAB
 * data region; yore_spawn_capture copies it into the caller's outbuf.
 * Buffer format (argbuf): same NUL-separated argv as yore.spawn.
 *
 * The cwd field (#143): EVERY yore_spawn* buffer begins with ash's current
 * working directory as a leading NUL-terminated string, so the host runs the
 * spawned applet with the shell's live cwd (which changes on `cd`) instead of a
 * hardcoded /Home. wasi-libc's emulated cwd is kept in sync with ash's curdir
 * by the cd builtin's chdir() (and by init(), ash-m3-m4.patch), so getcwd() is
 * authoritative. The guest applet then chdir()s to env PWD at startup (M4b's
 * wasi-pwd-chdir.patch), so relative paths resolve against the right place. */
#include <string.h>
#include <stdlib.h>
#include <unistd.h>
#include <poll.h>
#include <errno.h>
#include <stdarg.h>
#include <termios.h>
#include <pwd.h>

/* The controlling terminal's termios (§23.14 of docs/terminal.md). WASI has
 * no tty ioctls, so sh.wasm keeps the settings itself and tells the host's
 * line discipline what its local modes are now. ash's line editor
 * (FEATURE_EDITING) reads them with tcgetattr, clears ICANON/ECHO/ISIG for
 * its prompt, and restores them before running a command — exactly the
 * sequence a real tty sees. These strong definitions replace the shared
 * cooked-tty no-ops in wasi_sh_stubs.c for this binary only. */
__attribute__((import_module("yore"), import_name("tty_mode")))
extern void __yore_tty_mode(int lflag);

static struct termios yore_tty = {
    .c_iflag = ICRNL,
    .c_oflag = OPOST | ONLCR,
    .c_cflag = CS8 | CREAD,
    .c_lflag = ISIG | ICANON | ECHO | ECHOE | ECHOK | IEXTEN,
    .c_cc = {
        [VINTR] = 3, [VQUIT] = 28, [VERASE] = 127, [VKILL] = 21, [VEOF] = 4,
        [VMIN] = 1, [VSUSP] = 26, [VWERASE] = 23, [VLNEXT] = 22,
    },
};

int tcgetattr(int fd, struct termios *t) {
    if (!isatty(fd)) { errno = ENOTTY; return -1; }
    *t = yore_tty;
    return 0;
}

int tcsetattr(int fd, int action, const struct termios *t) {
    (void)action;
    if (!isatty(fd)) { errno = ENOTTY; return -1; }
    yore_tty = *t;
    __yore_tty_mode((int)t->c_lflag);
    return 0;
}

void cfmakeraw(struct termios *t) {
    t->c_iflag &= ~(IGNBRK | BRKINT | PARMRK | ISTRIP | INLCR | IGNCR | ICRNL | IXON);
    t->c_oflag &= ~OPOST;
    t->c_lflag &= ~(ECHO | ECHONL | ICANON | ISIG | IEXTEN);
    t->c_cflag = (t->c_cflag & ~(CSIZE | PARENB)) | CS8;
    t->c_cc[VMIN] = 1;
    t->c_cc[VTIME] = 0;
}

/* The commands the host can spawn, for the line editor's command-name
 * completion (ash-lineedit.patch's get_builtin_name): they are not files in a
 * $PATH directory. The host copies them into buf as NUL-terminated names and
 * returns the bytes needed, so a short buffer is retried at that size. */
__attribute__((import_module("yore"), import_name("command_names")))
extern int __yore_command_names(char *buf, int cap);

const char *yore_command_name(int i) {
    static char *names;
    static int len;
    static int pos;
    static int at;
    if (i == 0) { /* each completion starts over: re-read and rewind */
        int need = __yore_command_names(names, names ? len : 0);
        if (need > len || !names) {
            free(names);
            names = malloc(need > 0 ? need : 1);
            if (!names) { len = 0; return NULL; }
            len = need;
            need = __yore_command_names(names, len);
        }
        len = need;
        pos = 0;
        at = 0;
    }
    while (at < i && pos < len) { /* step to the i-th name */
        pos += (int)strlen(names + pos) + 1;
        at++;
    }
    return pos < len ? names + pos : NULL;
}

/* No user database under WASI, as for getpwnam in wasi_sh_stubs.c. The line
 * editor asks only for a prompt's \u, and for ~ when $HOME is unset. */
struct passwd *getpwuid(uid_t uid) {
    (void)uid;
    errno = ENOENT;
    return NULL;
}

/* The line editor wraps and redraws by the terminal's width, read with
 * ioctl(TIOCGWINSZ) before every prompt. Same host op as vi's shim in
 * wasi_vi_stubs.c (busybox.wasm); 0 from the host means no winsize. */
__attribute__((import_module("yore"), import_name("get_winsize")))
extern int __yore_get_winsize(void);

int ioctl(int fd, int request, ...) {
    (void)fd;
    if (request == TIOCGWINSZ) {
        va_list ap;
        va_start(ap, request);
        struct winsize *ws = va_arg(ap, struct winsize *);
        va_end(ap);
        int packed = __yore_get_winsize();
        if (packed <= 0) { errno = ENOTTY; return -1; }
        ws->ws_col = (packed >> 16) & 0xffff;
        ws->ws_row = packed & 0xffff;
        ws->ws_xpixel = ws->ws_ypixel = 0;
        return 0;
    }
    errno = ENOTTY;
    return -1;
}

/* poll() for sh.wasm (M6, #106): ash's `read` builtin polls fd 0 before every
 * byte (shell_common.c does so even with timeout -1), and wasi-libc's
 * poll→poll_oneoff fails on the shim's char-device stdin — so `read` bailed
 * out instantly without consuming input. Report requested fds as ready and
 * let the subsequent BLOCKING read() (BlockingStdin → OP.READ_STDIN futex) do
 * the waiting. `read -t N` timeouts therefore degrade to a blocking read.
 * (busybox.wasm is unaffected — vi's truthful yore.poll_stdin probe lives in
 * wasi_vi_stubs.c, which is linked into that binary only.) */
__attribute__((import_module("yore"), import_name("poll_signal")))
extern int __yore_poll_signal(int consume);
/* poll_stdin_ms (#182 item 3): timed stdin-readability wait over the futex —
 * blocks up to `ms` for stdin to become readable (1) or times out (0). */
__attribute__((import_module("yore"), import_name("poll_stdin_ms")))
extern int __yore_poll_stdin_ms(int ms);

int poll(struct pollfd *fds, nfds_t nfds, int timeout) {
    nfds_t i;
    int n = 0;
    /* #180 trap delivery: a pending host signal aborts the poll (EINTR-
     * style), so ash's `read` builtin stops blocking; the signal itself is
     * consumed + dispatched by the evaltree/cmdloop poll right after. */
    if (__yore_poll_signal(0))
        return -1;
    /* #182 item 3 (`read -t N`): a real timeout on a single stdin POLLIN —
     * ask the host to wait up to `timeout` ms for readability. timeout < 0
     * keeps the report-ready path (the blocking read does the waiting). */
    if (timeout >= 0 && nfds == 1 && fds[0].fd == 0 && (fds[0].events & POLLIN)) {
        if (__yore_poll_stdin_ms(timeout)) {
            fds[0].revents = POLLIN;
            return 1;
        }
        fds[0].revents = 0;
        return 0;
    }
    for (i = 0; i < nfds; i++) {
        fds[i].revents = (short)(fds[i].events & (POLLIN | POLLOUT));
        if (fds[i].revents) n++;
    }
    return n;
}

/* Pack ash's cwd as a leading NUL-terminated field at buf[0..] (see header).
 * Returns the field length including the NUL terminator. */
static int yore_pack_cwd(char *buf, int bufsz) {
    if (!getcwd(buf, (size_t)bufsz) || buf[0] != '/')
        strcpy(buf, "/Home");   /* wasi-libc had no cwd — fall back to /Home */
    return (int)strlen(buf) + 1;
}

__attribute__((import_module("yore"), import_name("spawn")))
extern int __yore_spawn(const char *argbuf, int len, int argc);

__attribute__((import_module("yore"), import_name("spawn_pipeline")))
extern int __yore_spawn_pipeline(const char *buf, int len, int nstages);

/* spawn_redirect: runs one external command with file redirections.
 * Returns exit code. */
__attribute__((import_module("yore"), import_name("spawn_redirect")))
extern int __yore_spawn_redirect(const char *buf, int len, int argc, int nredirs);

/* spawn_capture: runs one external command, writes its stdout into outbuf.
 * Returns number of bytes captured (>= 0) or -1 on error.
 * The host writes captured output into the SAB; this import copies it out. */
__attribute__((import_module("yore"), import_name("spawn_capture")))
extern int __yore_spawn_capture(const char *argbuf, int arglen, int argc,
                              char *outbuf, int outbuf_size);

int yore_spawn(char **argv) {
    static char buf[16384];
    int argc = 0, off = 0;
    off += yore_pack_cwd(buf, (int)sizeof(buf));   /* leading cwd field (#143) */
    for (; argv[argc]; argc++) {
        int n = (int)strlen(argv[argc]) + 1;   /* include NUL */
        if (off + n > (int)sizeof(buf)) return 126;
        memcpy(buf + off, argv[argc], n);
        off += n;
    }
    return __yore_spawn(buf, off, argc);
}

/* yore_spawn_pipeline — called by evalpipe when every stage resolves to
 * CMDUNKNOWN.  `stages` is an array of char** pointers (one per stage),
 * each pointing to a NULL-terminated argv array.
 * `nstages` is the number of stages.
 * Returns the exit code of the last stage. */
int yore_spawn_pipeline(char ***stages, int nstages) {
    static char buf[65536];
    int off = 0;
    int s, i;

    off += yore_pack_cwd(buf, (int)sizeof(buf));   /* leading cwd field (#143) */

    /* encode nstages as little-endian int32 */
    buf[off++] = (char)(nstages & 0xff);
    buf[off++] = (char)((nstages >> 8) & 0xff);
    buf[off++] = (char)((nstages >> 16) & 0xff);
    buf[off++] = (char)((nstages >> 24) & 0xff);

    for (s = 0; s < nstages; s++) {
        char **argv = stages[s];
        int argc = 0;
        while (argv[argc]) argc++;

        /* encode argc as little-endian int32 */
        buf[off++] = (char)(argc & 0xff);
        buf[off++] = (char)((argc >> 8) & 0xff);
        buf[off++] = (char)((argc >> 16) & 0xff);
        buf[off++] = (char)((argc >> 24) & 0xff);
        if (off > (int)sizeof(buf) - 4) return 126;

        for (i = 0; i < argc; i++) {
            int n = (int)strlen(argv[i]) + 1;  /* include NUL */
            if (off + n > (int)sizeof(buf)) return 126;
            memcpy(buf + off, argv[i], n);
            off += n;
        }
    }
    return __yore_spawn_pipeline(buf, off, nstages);
}

/* yore_spawn_redirect — called from evalcommand when CMDUNKNOWN has redirects.
 * `argv` is the NULL-terminated argument vector.
 * `redirs` is an array of nredirs redirect specs; each spec is:
 *   { int fd; int op; const char *path; }
 * We encode them as:
 *   [argc: i32][nredirs: i32][argv bytes...][redir specs...]
 *   Each redir spec: [fd: i32][op: i32][NUL-terminated path] */
typedef struct {
    int fd;
    int op;   /* 0=truncate(>), 1=append(>>), 2=read(<) */
    const char *path;
} yore_redir_spec;

int yore_spawn_redirect(char **argv, const yore_redir_spec *redirs, int nredirs) {
    static char buf[32768];
    int off = 0, argc = 0, i;
    int argc_off, nredirs_off;

    off += yore_pack_cwd(buf, (int)sizeof(buf));   /* leading cwd field (#143) */

    /* Reserve space for [argc: i32][nredirs: i32] header */
    argc_off   = off; off += 4;
    nredirs_off = off; off += 4;

    /* Pack argv strings */
    for (argc = 0; argv[argc]; argc++) {
        int n = (int)strlen(argv[argc]) + 1;
        if (off + n > (int)sizeof(buf)) return 126;
        memcpy(buf + off, argv[argc], n);
        off += n;
    }

    /* Pack redirect specs */
    for (i = 0; i < nredirs; i++) {
        int plen = (int)strlen(redirs[i].path) + 1;
        if (off + 8 + plen > (int)sizeof(buf)) break; /* skip if no room */
        buf[off + 0] = (char)(redirs[i].fd & 0xff);
        buf[off + 1] = (char)((redirs[i].fd >> 8) & 0xff);
        buf[off + 2] = (char)((redirs[i].fd >> 16) & 0xff);
        buf[off + 3] = (char)((redirs[i].fd >> 24) & 0xff);
        buf[off + 4] = (char)(redirs[i].op & 0xff);
        buf[off + 5] = (char)((redirs[i].op >> 8) & 0xff);
        buf[off + 6] = (char)((redirs[i].op >> 16) & 0xff);
        buf[off + 7] = (char)((redirs[i].op >> 24) & 0xff);
        off += 8;
        memcpy(buf + off, redirs[i].path, plen);
        off += plen;
    }

    /* Write header (argc, nredirs) */
    buf[argc_off + 0] = (char)(argc & 0xff);
    buf[argc_off + 1] = (char)((argc >> 8) & 0xff);
    buf[argc_off + 2] = (char)((argc >> 16) & 0xff);
    buf[argc_off + 3] = (char)((argc >> 24) & 0xff);
    buf[nredirs_off + 0] = (char)(nredirs & 0xff);
    buf[nredirs_off + 1] = (char)((nredirs >> 8) & 0xff);
    buf[nredirs_off + 2] = (char)((nredirs >> 16) & 0xff);
    buf[nredirs_off + 3] = (char)((nredirs >> 24) & 0xff);

    return __yore_spawn_redirect(buf, off, argc, nredirs);
}

/* yore_spawn_capture — run argv[0..] and capture stdout into outbuf.
 * Returns bytes captured (>= 0) or -1 on error. */
int yore_spawn_capture(char **argv, char *outbuf, int outbuf_size) {
    static char argbuf[16384];
    int argc = 0, off = 0;
    off += yore_pack_cwd(argbuf, (int)sizeof(argbuf));   /* leading cwd field (#143) */
    for (; argv[argc]; argc++) {
        int n = (int)strlen(argv[argc]) + 1;
        if (off + n > (int)sizeof(argbuf)) return -1;
        memcpy(argbuf + off, argv[argc], n);
        off += n;
    }
    return __yore_spawn_capture(argbuf, off, argc, outbuf, outbuf_size);
}
