/* wasi_stubs.c — implementations of POSIX functions wasi-libc omits, for the
 * busybox grep/sed/awk wasm build. Process/ownership operations are
 * meaningless under WASI preview1, so they no-op or fail cleanly; mkstemp is
 * implemented atop open() because `sed -i` needs working temp files. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <fcntl.h>
#include <errno.h>
#include <unistd.h>
#include <sys/types.h>

/* No subprocesses under WASI */
FILE *popen(const char *cmd, const char *mode) { (void)cmd; (void)mode; errno = ENOSYS; return NULL; }
int   pclose(FILE *f) { (void)f; errno = ENOSYS; return -1; }

/* Ownership is meaningless under WASI — succeed as a no-op so `sed -i` etc.
 * don't abort trying to preserve uid/gid. */
int fchown(int fd, uid_t u, gid_t g) { (void)fd; (void)u; (void)g; return 0; }

/* mkstemp atop open(O_CREAT|O_EXCL) — required by `sed -i` temp files. */
int mkstemp(char *tmpl) {
  size_t len = strlen(tmpl);
  if (len < 6 || strcmp(tmpl + len - 6, "XXXXXX") != 0) { errno = EINVAL; return -1; }
  static const char cs[] = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  uint64_t seed = (uint64_t)(uintptr_t)tmpl ^ 0x9e3779b97f4a7c15ULL;
  for (int attempt = 0; attempt < 256; attempt++) {
    seed = seed * 6364136223846793005ULL + 1442695040888963407ULL;
    uint64_t r = seed;
    for (int i = 0; i < 6; i++) { tmpl[len - 6 + i] = cs[r % 62]; r /= 62; }
    int fd = open(tmpl, O_RDWR | O_CREAT | O_EXCL, 0600);
    if (fd >= 0) return fd;
    if (errno != EEXIST) return -1;
  }
  errno = EEXIST;
  return -1;
}
