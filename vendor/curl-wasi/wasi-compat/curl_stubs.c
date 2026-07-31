// curl_stubs.c — the small libc/mbedTLS gaps curl.wasm needs on wasm32-wasi,
// beyond the socket bridge in yore_net.c. Built into curl.wasm by build.sh.
//
//  - mbedTLS platform hooks (MBEDTLS_ENTROPY_HARDWARE_ALT +
//    MBEDTLS_PLATFORM_MS_TIME_ALT — see build.sh's mbedtls config): seed the
//    CSPRNG from WASI getentropy(), and give a monotonic millisecond clock.
//  - termios stubs: curl's tool_getpass.c references tcgetattr/tcsetattr to
//    disable echo for an interactive password prompt. curl.wasm never reads a
//    password interactively (no tty control), so these fail cleanly — the
//    symbols just have to resolve at link time.

#include <stddef.h>
#include <stdint.h>
#include <time.h>
#include <unistd.h>
#include <errno.h>

// ── mbedTLS platform hooks ───────────────────────────────────────────────────

int mbedtls_hardware_poll(void *data, unsigned char *output, size_t len, size_t *olen) {
  (void)data;
  if (getentropy(output, len) != 0) return -1;
  if (olen) *olen = len;
  return 0;
}

typedef int64_t mbedtls_ms_time_t;

mbedtls_ms_time_t mbedtls_ms_time(void) {
  struct timespec tv;
  clock_gettime(CLOCK_MONOTONIC, &tv);
  return (mbedtls_ms_time_t)tv.tv_sec * 1000 + tv.tv_nsec / 1000000;
}

// ── termios stubs (no interactive tty control under WASI) ────────────────────

struct termios;

int tcgetattr(int fd, struct termios *t) {
  (void)fd;
  (void)t;
  errno = ENOTTY;
  return -1;
}

int tcsetattr(int fd, int actions, const struct termios *t) {
  (void)fd;
  (void)actions;
  (void)t;
  errno = ENOTTY;
  return -1;
}
