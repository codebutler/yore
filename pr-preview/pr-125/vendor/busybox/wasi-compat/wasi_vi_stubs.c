/* wasi_vi_stubs.c — shims needed by busybox vi (#91 item 3) that wasi-libc
 * doesn't usefully provide. Linked ONLY into busybox.wasm (not sh.wasm), so it
 * can't alter ash's binary. */

#include <poll.h>

/* Host bridge: "is stdin readable right now?" — 1 if a byte is buffered (or
 * EOF), else 0. Serviced over the futex SAB (OP.POLL_STDIN) by the JS worker;
 * imported from the "cb" module, same as sh.wasm's cb.spawn. busybox.wasm
 * therefore imports cb.poll_stdin in addition to wasi_snapshot_preview1
 * (build.sh's import check allows this one cb import for busybox.wasm). */
__attribute__((import_module("cb"), import_name("poll_stdin")))
extern int cb_poll_stdin(void);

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
    int ready = (timeout < 0 || timeout > 100) ? 1 : cb_poll_stdin();
    for (nfds_t i = 0; i < nfds; i++) fds[i].revents = ready ? (fds[i].events & POLLIN) : 0;
    return ready ? (int)nfds : 0;
}
