/* Adapt libbb's decoder boundary, not individual archive applets. WASI has
 * no fork: decode synchronously into a bounded buffer, then replace the
 * input descriptor with an anonymous host-owned read stream. */
#include "libbb.h"
#include "bb_archive.h"

__attribute__((import_module("yore"), import_name("fd_replace")))
extern int yore_fd_replace(int fd, const void *bytes, size_t size);

void FAST_FUNC __wrap_fork_transformer(int fd, int signature_skipped,
    IF_DESKTOP(long long) int FAST_FUNC (*transformer)(transformer_state_t *))
{
    transformer_state_t state;
    init_transformer_state(&state);
    state.src_fd = fd;
    state.signature_skipped = signature_skipped;
    state.mem_output_size_max = 64 * 1024 * 1024;
    IF_DESKTOP(long long) int result = transformer(&state);
    if (result < 0 || (!state.mem_output_buf && state.mem_output_size)) {
        free(state.mem_output_buf);
        bb_simple_error_msg_and_die("decompression failed (64 MiB output limit)");
    }
    int error = yore_fd_replace(fd, state.mem_output_buf, state.mem_output_size);
    free(state.mem_output_buf);
    if (error) { errno = error; bb_simple_perror_msg_and_die("decoded input"); }
}
