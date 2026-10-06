/* wasi_vi_stubs.c — shims needed by busybox vi (#91 item 3) that wasi-libc
 * doesn't usefully provide. Linked ONLY into busybox.wasm (not sh.wasm), so it
 * can't alter ash's binary. */

#include <errno.h>
#include <poll.h>
#include <stdarg.h>
#include <termios.h> /* compat header: struct winsize + TIOCGWINSZ */

/* Host bridge: "is stdin readable right now?" — 1 if a byte is buffered (or
 * EOF), else 0. Serviced over the futex SAB (OP.POLL_STDIN) by the JS worker;
 * imported from the "yore" module, same as sh.wasm's yore.spawn. busybox.wasm
 * therefore imports yore.poll_stdin in addition to wasi_snapshot_preview1
 * (build.sh's import check allows this one yore import for busybox.wasm). */
__attribute__((import_module("yore"), import_name("poll_stdin")))
extern int yore_poll_stdin(void);
__attribute__((import_module("yore"), import_name("poll_fd")))
extern int yore_poll_fd(int fd, int timeout);

/* No real poll under WASI (poll_oneoff isn't wired into the shim, so libc
 * poll() fails with ENOSYS — which spams vi and breaks its input loop). vi uses
 * poll() two ways, distinguished by the timeout it passes; serve both:
 *   - block for the next key (long / infinite timeout) → report the fd readable,
 *     so vi does a blocking read and the host's line discipline feeds it the
 *     live keystroke.
 *   - ESC-vs-escape-sequence lookahead (short timeout) → ask the host whether a
 *     byte is ACTUALLY buffered. With atomic raw delivery the rest of an arrow's
 *     ESC [ A is already queued after the ESC read, so the lookahead succeeds
 *     and arrows navigate (#112); a lone ESC leaves nothing buffered and is
 *     taken as ESC. (The old shim guessed "not readable" from the short timeout
 *     alone, which degraded every arrow to its component keys.) */
int poll(struct pollfd *fds, nfds_t nfds, int timeout) {
    int count = 0;
    for (nfds_t i = 0; i < nfds; i++) {
        int ready = fds[i].fd == 0
            ? ((timeout < 0 || timeout > 100) ? 1 : yore_poll_stdin())
            : yore_poll_fd(fds[i].fd, timeout);
        fds[i].revents = ready ? (fds[i].events & POLLIN) : 0;
        if (fds[i].revents) count++;
    }
    return count;
}

/* Host bridge: the LIVE tty window size, packed (cols<<16)|rows; 0 when the
 * host has no winsize for this spawn (non-tty stdio). Serviced over the futex
 * SAB (OP.GET_WINSIZE), same shape as yore.poll_stdin above. */
__attribute__((import_module("yore"), import_name("get_winsize")))
extern int yore_get_winsize(void);

/* WASI has no ioctl syscall; wasi-libc's ioctl() fails ENOTTY for everything,
 * which is why vi used to read its size from the COLUMNS/LINES env once at
 * launch and never reflow (#119). With FEATURE_VI_WIN_RESIZE enabled, vi's
 * refresh() re-queries via get_terminal_width_height() → ioctl(TIOCGWINSZ)
 * after every key — define a strong ioctl here (the object file beats the libc
 * archive at link) that answers TIOCGWINSZ from the host. The terminal injects
 * a NUL key on resize to wake vi's blocked read, so the reflow is immediate.
 * Anything else still fails ENOTTY, and a 0 from the host (no winsize) does
 * too — get_terminal_width_height then falls back to the env, the pre-#119
 * behavior. */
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
