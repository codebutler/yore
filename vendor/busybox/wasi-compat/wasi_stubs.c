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

/* DNS helpers referenced by libbb/xconnect when a lookup fails. The real
 * resolution is --wrap'd to yore_net.c; these only satisfy the link for the
 * error-reporting path. */
#include <netdb.h>
#include <arpa/inet.h>
#include <signal.h>

int h_errno;
const char *gai_strerror(int err) {
  (void)err;
  return "Name or service not known";
}

/* wasi-libc declares inet_ntoa but doesn't define it (no IP stack). xconnect
 * only uses it in an error bb_error_msg path after connect() fails. */
char *inet_ntoa(struct in_addr in) {
  static char buf[16];
  const unsigned char *p = (const unsigned char *)&in.s_addr;
  /* Manual dotted-quad — snprintf would pull more of libc, and this is
   * diagnostic-only. Network byte order is already how s_addr is stored. */
  char *d = buf;
  for (int i = 0; i < 4; i++) {
    unsigned v = p[i];
    if (v >= 100) { *d++ = '0' + (char)(v / 100); v %= 100; *d++ = '0' + (char)(v / 10); v %= 10; }
    else if (v >= 10) { *d++ = '0' + (char)(v / 10); v %= 10; }
    *d++ = '0' + (char)v;
    if (i < 3) *d++ = '.';
  }
  *d = 0;
  return buf;
}

/* Service-name → port. Telnet passes a numeric port; returning NULL makes
 * xconnect fall through to its numeric parser / default. */
struct servent *getservbyname(const char *name, const char *proto) {
  (void)name;
  (void)proto;
  return NULL;
}

/* telnet's console-escape ^]z tries kill(0, SIGTSTP) to suspend — no job
 * control under WASI; ignore. */
int kill(pid_t pid, int sig) {
  (void)pid;
  (void)sig;
  errno = ENOSYS;
  return -1;
}
