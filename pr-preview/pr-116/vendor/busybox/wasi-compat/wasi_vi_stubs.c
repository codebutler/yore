/* wasi_vi_stubs.c — shims needed by busybox vi (#91 item 3) that wasi-libc
 * doesn't usefully provide. Linked ONLY into busybox.wasm (not sh.wasm), so it
 * can't alter ash's binary. */

#include <poll.h>

/* No real poll under WASI (poll_oneoff isn't wired into the shim, so libc
 * poll() fails with ENOSYS — which spams vi and breaks its input loop). vi uses
 * poll() two ways, distinguished by the timeout it passes; emulate both:
 *   - block for the next key (long / infinite timeout) → report the fd readable,
 *     so vi does a blocking read and the host's line discipline feeds it the
 *     live keystroke.
 *   - ESC-vs-escape-sequence lookahead (short timeout) → report a timeout, so a
 *     lone ESC is taken as a key instead of blocking on a sequence byte that
 *     never comes. (Arrow keys, which ARE such sequences, degrade to their
 *     component keys — a follow-up; hjkl navigation works.) */
int poll(struct pollfd *fds, nfds_t nfds, int timeout) {
    int ready = (timeout < 0 || timeout > 100);
    for (nfds_t i = 0; i < nfds; i++) fds[i].revents = ready ? (fds[i].events & POLLIN) : 0;
    return ready ? (int)nfds : 0;
}
