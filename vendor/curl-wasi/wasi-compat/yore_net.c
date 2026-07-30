// yore_net.c — the BSD-sockets → yore net-bridge shim for curl.wasm (#91 network
// utils). WASI preview1 has no sockets, so curl's socket layer (lib/cf-socket.c,
// lib/hostip.c) is redirected here at link time via `-Wl,--wrap=<fn>` (see
// vendor/curl-wasi/build.sh). Each wrapped call marshals into a `yore.sock_*` /
// `yore.sock_resolve` import, which the WASI worker (js/kernel/wasi/wasi-worker.ts)
// forwards over the futex net bridge (OP.SOCK_* / OP.RESOLVE in
// js/kernel/wasi/futex.ts) to the main-thread WISP servicer. So curl's TLS +
// HTTP engine runs unmodified inside the wasm; only the transport is bridged.
//
// Socket fds live in a HIGH, fixed range (SOCK_FD_BASE ≥ WASI's file-fd space,
// and < FD_SETSIZE so a stray select() fd_set can't overflow) so they never
// collide with the WASI file-fd table. `__wrap_close/poll/fcntl/ioctl/read/write`
// route socket-range fds here and delegate everything else to the real libc
// call (`__real_*`). The rest (socket/connect/send/recv/getaddrinfo/…) are pure
// socket calls with no file-fd meaning, so their wrappers never delegate.
//
// SOCK_FD_BASE is overridable at compile time: curl uses the default 500;
// busybox.wasm also links ash's dup-slot stubs which claim 500..519, so its
// build passes -DSOCK_FD_BASE=700.
//
// This is the editable source (like vendor/busybox/wasi-compat/yore_spawn.c) —
// never hand-edit the emitted curl.wasm; re-run build.sh.

#include <errno.h>
#include <stdint.h>
#include <stddef.h>
#include <stdlib.h>
#include <string.h>
#include <stdarg.h>
#include <poll.h>
#include <fcntl.h>
#include <sys/socket.h>
#include <sys/select.h>
#include <sys/time.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#include <netdb.h>

// ── yore.* imports (serviced by the WASI worker → futex net bridge) ────────────
#define YORE_IMPORT(name) __attribute__((import_module("yore"), import_name(name)))

YORE_IMPORT("sock_connect") extern int yore_sock_connect(int fd, const char *host, int hostlen, int port);
YORE_IMPORT("sock_send") extern int yore_sock_send(int fd, const void *buf, int len);
YORE_IMPORT("sock_recv") extern int yore_sock_recv(int fd, void *buf, int maxlen, int nonblock);
YORE_IMPORT("sock_close") extern int yore_sock_close(int fd);
YORE_IMPORT("sock_poll") extern int yore_sock_poll(int fd, int timeout_ms);
YORE_IMPORT("sock_resolve") extern int yore_sock_resolve(const char *host, int hostlen, char *out, int outsize);

// The negative results the bridge returns (NEGATED). Keep in sync with
// NET_ERR in js/kernel/wasi/futex.ts.
enum {
  YORE_EAGAIN = 1,
  YORE_ECONNRESET = 2,
  YORE_ECONNREFUSED = 3,
  YORE_ENOTCONN = 4,
  YORE_ENOSYS = 5,
  YORE_EINVAL = 6,
};

/** Map a bridge error enum → the matching wasi-libc errno (values differ from
 *  Linux, so translate by NAME). */
static int yore_errno(int neg) {
  switch (neg) {
    case YORE_EAGAIN: return EAGAIN;
    case YORE_ECONNRESET: return ECONNRESET;
    case YORE_ECONNREFUSED: return ECONNREFUSED;
    case YORE_ENOTCONN: return ENOTCONN;
    case YORE_ENOSYS: return ENOSYS;
    case YORE_EINVAL: return EINVAL;
    default: return EIO;
  }
}

// Poll result bits (OP.SOCK_POLL). Keep in sync with POLL_* in futex.ts.
#define YORE_POLL_READABLE 1
#define YORE_POLL_CLOSED 4

// ── Socket fd namespace ──────────────────────────────────────────────────────
// A one-shot curl process opens only a handful of WASI file fds (stdio + the
// preopens + the CA bundle), so 500 clears them with wide margin, and 500+128
// stays < FD_SETSIZE (1024) so any select() fd_set is safe. Busybox overrides
// to 700 (see file header).
#ifndef SOCK_FD_BASE
#define SOCK_FD_BASE 500
#endif
#define MAX_SOCK 128

typedef struct {
  int used;
  int connected;
  int nonblock;
} SockSlot;

static SockSlot slots[MAX_SOCK];

static int is_sock(int fd) { return fd >= SOCK_FD_BASE && fd < SOCK_FD_BASE + MAX_SOCK; }
static SockSlot *slot_of(int fd) { return is_sock(fd) ? &slots[fd - SOCK_FD_BASE] : NULL; }

// ── __real_* (the genuine libc calls, for delegating non-socket fds) ─────────
extern int __real_close(int fd);
extern int __real_poll(struct pollfd *fds, nfds_t nfds, int timeout);
extern int __real_fcntl(int fd, int cmd, ...);
extern int __real_ioctl(int fd, unsigned long req, ...);
extern ssize_t __real_read(int fd, void *buf, size_t len);
extern ssize_t __real_write(int fd, const void *buf, size_t len);

// ── socket / connect ─────────────────────────────────────────────────────────

int __wrap_socket(int domain, int type, int protocol) {
  (void)domain;
  (void)type;
  (void)protocol;
  for (int i = 0; i < MAX_SOCK; i++) {
    if (!slots[i].used) {
      slots[i].used = 1;
      slots[i].connected = 0;
      slots[i].nonblock = 0;
      return SOCK_FD_BASE + i;
    }
  }
  errno = EMFILE;
  return -1;
}

int __wrap_connect(int fd, const struct sockaddr *addr, socklen_t addrlen) {
  (void)addrlen;
  SockSlot *s = slot_of(fd);
  if (!s || !s->used) {
    errno = EBADF;
    return -1;
  }
  if (!addr || addr->sa_family != AF_INET) {
    errno = EAFNOSUPPORT;
    return -1;
  }
  const struct sockaddr_in *sin = (const struct sockaddr_in *)addr;
  char host[64];
  // sin_addr is network-order; inet_ntop gives dotted-quad the bridge resolves.
  if (!inet_ntop(AF_INET, &sin->sin_addr, host, sizeof host)) {
    errno = EINVAL;
    return -1;
  }
  int port = ntohs(sin->sin_port);
  int rc = yore_sock_connect(fd, host, (int)strlen(host), port);
  if (rc < 0) {
    errno = yore_errno(-rc);
    return -1;
  }
  s->connected = 1;
  // Optimistic (Wisp has no connect-ack): a nonblocking connect() reports
  // EINPROGRESS so curl then poll()s for writability — which we always grant.
  if (s->nonblock) {
    errno = EINPROGRESS;
    return -1;
  }
  return 0;
}

// ── send / recv (and the sendto/recvfrom curl may fall back to) ──────────────

ssize_t __wrap_send(int fd, const void *buf, size_t len, int flags) {
  (void)flags;
  SockSlot *s = slot_of(fd);
  if (!s || !s->used) {
    errno = EBADF;
    return -1;
  }
  int rc = yore_sock_send(fd, buf, (int)len);
  if (rc < 0) {
    errno = yore_errno(-rc);
    return -1;
  }
  return rc;
}

ssize_t __wrap_recv(int fd, void *buf, size_t len, int flags) {
  (void)flags;
  SockSlot *s = slot_of(fd);
  if (!s || !s->used) {
    errno = EBADF;
    return -1;
  }
  int rc = yore_sock_recv(fd, buf, (int)len, s->nonblock);
  if (rc < 0) {
    errno = yore_errno(-rc);
    return -1;
  }
  return rc; // 0 = graceful EOF
}

ssize_t __wrap_sendto(int fd, const void *buf, size_t len, int flags,
                      const struct sockaddr *dst, socklen_t dstlen) {
  (void)dst;
  (void)dstlen;
  return __wrap_send(fd, buf, len, flags);
}

ssize_t __wrap_recvfrom(int fd, void *buf, size_t len, int flags,
                        struct sockaddr *src, socklen_t *srclen) {
  if (src && srclen) *srclen = 0;
  return __wrap_recv(fd, buf, len, flags);
}

// ── poll (curl's event loop; HAVE_POLL is set in the cmake config) ───────────
// Busybox telnet polls stdin + the net fd together. When the set mixes socket
// and file fds we can't park forever on just the socket (stdin would starve)
// or just stdin (the net would starve) — slice-wait on the socket and
// nonblocking-probe both sides each wake.

static int probe_socks(struct pollfd *fds, nfds_t nfds); // defined just below

static int probe_files(struct pollfd *fds, nfds_t nfds) {
  int ready = 0;
  for (nfds_t i = 0; i < nfds; i++) {
    if (is_sock(fds[i].fd)) continue;
    struct pollfd one = { .fd = fds[i].fd, .events = fds[i].events, .revents = 0 };
    // timeout 0: wasi_vi_stubs' poll (busybox) routes this through yore.poll_stdin
    // for fd 0; wasi-libc's poll does the same shape for curl (no file fds in
    // its socket waits anyway).
    if (__real_poll(&one, 1, 0) > 0 && one.revents) {
      fds[i].revents = one.revents;
      ready++;
    } else {
      fds[i].revents = 0;
    }
  }
  return ready;
}

int __wrap_poll(struct pollfd *fds, nfds_t nfds, int timeout) {
  // Count socket fds; a set with none (incl. curl's pure-timeout poll(NULL,0,ms)
  // and any file-fd poll) delegates to the real WASI poll, which sleeps properly.
  int nsock = 0, nfile = 0, first_sock = -1;
  for (nfds_t i = 0; i < nfds; i++) {
    if (is_sock(fds[i].fd)) {
      nsock++;
      if (first_sock < 0) first_sock = (int)i;
    } else {
      nfile++;
    }
  }
  if (nsock == 0) return __real_poll(fds, nfds, timeout);

  // Socket-only (curl's event loop): park once for the full timeout.
  if (nfile == 0) {
    int ready = probe_socks(fds, nfds);
    if (ready > 0 || timeout == 0) return ready;
    int slice = timeout < 0 ? 60000 : timeout;
    yore_sock_poll(fds[first_sock].fd, slice);
    return probe_socks(fds, nfds);
  }

  // Mixed stdin+socket (busybox telnet): multiplex with short socket parks.
  int elapsed = 0;
  for (;;) {
    for (nfds_t i = 0; i < nfds; i++) fds[i].revents = 0;
    int ready = probe_socks(fds, nfds) + probe_files(fds, nfds);
    if (ready > 0) return ready;
    if (timeout == 0) return 0;
    if (timeout > 0 && elapsed >= timeout) return 0;
    int slice = 50;
    if (timeout > 0 && timeout - elapsed < slice) slice = timeout - elapsed;
    if (slice <= 0) return 0;
    yore_sock_poll(fds[first_sock].fd, slice);
    elapsed += slice;
  }
}

// Fill revents for each socket fd from a non-blocking yore.sock_poll; POLLOUT is
// always granted (Wisp buffers sends). Returns the count with revents != 0.
static int probe_socks(struct pollfd *fds, nfds_t nfds) {
  int ready = 0;
  for (nfds_t i = 0; i < nfds; i++) {
    if (!is_sock(fds[i].fd)) continue;
    int mask = yore_sock_poll(fds[i].fd, 0);
    short re = 0;
    if (mask & YORE_POLL_READABLE) re |= POLLIN;
    if (mask & YORE_POLL_CLOSED) re |= POLLHUP;
    if (fds[i].events & POLLOUT) re |= POLLOUT; // always writable over Wisp
    fds[i].revents = re;
    if (re) ready++;
  }
  return ready;
}

// busybox (and POSIX) use read()/write() on connected stream sockets; curl
// uses send()/recv(). Route the socket-range fds through the bridge.
ssize_t __wrap_read(int fd, void *buf, size_t len) {
  if (is_sock(fd)) return __wrap_recv(fd, buf, len, 0);
  return __real_read(fd, buf, len);
}

ssize_t __wrap_write(int fd, const void *buf, size_t len) {
  if (is_sock(fd)) return __wrap_send(fd, buf, len, 0);
  return __real_write(fd, buf, len);
}

// select() → poll() shim (curl uses poll when HAVE_POLL, but keep this correct
// for the fd_set fallback paths in libcurl's util code).
int __wrap_select(int nfds, fd_set *rfds, fd_set *wfds, fd_set *efds, struct timeval *tv) {
  (void)efds;
  struct pollfd pf[MAX_SOCK + 8];
  nfds_t n = 0;
  for (int fd = 0; fd < nfds && n < (nfds_t)(sizeof pf / sizeof pf[0]); fd++) {
    short ev = 0;
    if (rfds && FD_ISSET(fd, rfds)) ev |= POLLIN;
    if (wfds && FD_ISSET(fd, wfds)) ev |= POLLOUT;
    if (!ev) continue;
    pf[n].fd = fd;
    pf[n].events = ev;
    pf[n].revents = 0;
    n++;
  }
  int timeout = tv ? (int)(tv->tv_sec * 1000 + tv->tv_usec / 1000) : -1;
  int rc = __wrap_poll(pf, n, timeout);
  if (rc <= 0) {
    if (rfds) FD_ZERO(rfds);
    if (wfds) FD_ZERO(wfds);
    return rc;
  }
  if (rfds) FD_ZERO(rfds);
  if (wfds) FD_ZERO(wfds);
  int count = 0;
  for (nfds_t i = 0; i < n; i++) {
    if (rfds && (pf[i].revents & (POLLIN | POLLHUP))) {
      FD_SET(pf[i].fd, rfds);
      count++;
    }
    if (wfds && (pf[i].revents & POLLOUT)) {
      FD_SET(pf[i].fd, wfds);
      count++;
    }
  }
  return count;
}

// ── close / fcntl / ioctl (delegate non-socket fds to libc) ──────────────────

int __wrap_close(int fd) {
  SockSlot *s = slot_of(fd);
  if (s && s->used) {
    yore_sock_close(fd);
    s->used = 0;
    s->connected = 0;
    s->nonblock = 0;
    return 0;
  }
  return __real_close(fd);
}

int __wrap_fcntl(int fd, int cmd, ...) {
  SockSlot *s = slot_of(fd);
  if (!s || !s->used) {
    // Delegate to libc for real file fds. fcntl is variadic; F_SETFL/F_DUPFD
    // take an int arg, F_GETFL/F_GETFD take none — pass an int through, which
    // covers every command curl uses on a file fd.
    va_list ap;
    va_start(ap, cmd);
    int arg = va_arg(ap, int);
    va_end(ap);
    return __real_fcntl(fd, cmd, arg);
  }
  switch (cmd) {
    case F_GETFL:
      return s->nonblock ? O_NONBLOCK : 0;
    case F_SETFL: {
      va_list ap;
      va_start(ap, cmd);
      int flags = va_arg(ap, int);
      va_end(ap);
      s->nonblock = (flags & O_NONBLOCK) ? 1 : 0;
      return 0;
    }
    case F_GETFD:
    case F_SETFD:
      return 0; // no CLOEXEC concept for a virtual socket
    default:
      return 0;
  }
}

int __wrap_ioctl(int fd, unsigned long req, ...) {
  SockSlot *s = slot_of(fd);
  if (!s || !s->used) {
    va_list ap;
    va_start(ap, req);
    void *arg = va_arg(ap, void *);
    va_end(ap);
    return __real_ioctl(fd, req, arg);
  }
  if (req == FIONBIO) {
    va_list ap;
    va_start(ap, req);
    int *on = va_arg(ap, int *);
    va_end(ap);
    s->nonblock = (on && *on) ? 1 : 0;
    return 0;
  }
  return 0;
}

// ── setsockopt / getsockopt / getpeername / getsockname / shutdown ───────────
// Socket options (SO_KEEPALIVE, TCP_NODELAY, SO_ERROR, …) are no-ops over Wisp;
// curl only needs them to not fail. SO_ERROR must report 0 so curl treats the
// optimistic connect as complete.

int __wrap_setsockopt(int fd, int level, int optname, const void *val, socklen_t len) {
  (void)fd;
  (void)level;
  (void)optname;
  (void)val;
  (void)len;
  return 0;
}

int __wrap_getsockopt(int fd, int level, int optname, void *val, socklen_t *len) {
  (void)fd;
  (void)level;
  if (optname == SO_ERROR && val && len && *len >= (socklen_t)sizeof(int)) {
    *(int *)val = 0; // connect succeeded (optimistic)
    *len = sizeof(int);
    return 0;
  }
  if (val && len && *len >= (socklen_t)sizeof(int)) {
    *(int *)val = 0;
    *len = sizeof(int);
  }
  return 0;
}

// A synthetic local/peer address so curl's verbose "Connected to …" prints
// something coherent. The real peer is opaque behind the Wisp relay.
static int fill_dummy_sockaddr(struct sockaddr *addr, socklen_t *addrlen) {
  if (!addr || !addrlen || *addrlen < (socklen_t)sizeof(struct sockaddr_in)) {
    errno = EINVAL;
    return -1;
  }
  struct sockaddr_in sin;
  memset(&sin, 0, sizeof sin);
  sin.sin_family = AF_INET;
  sin.sin_port = 0;
  sin.sin_addr.s_addr = 0;
  memcpy(addr, &sin, sizeof sin);
  *addrlen = sizeof sin;
  return 0;
}

int __wrap_getpeername(int fd, struct sockaddr *addr, socklen_t *addrlen) {
  (void)fd;
  return fill_dummy_sockaddr(addr, addrlen);
}

int __wrap_getsockname(int fd, struct sockaddr *addr, socklen_t *addrlen) {
  (void)fd;
  return fill_dummy_sockaddr(addr, addrlen);
}

int __wrap_shutdown(int fd, int how) {
  (void)how;
  SockSlot *s = slot_of(fd);
  if (!s || !s->used) {
    errno = EBADF;
    return -1;
  }
  return 0; // the stream tears down on close()
}

// bind() — curl only binds a socket for --interface / a fixed local port, which
// the Wisp uplink can't honour. Accept-and-ignore so an unqualified request
// still connects from whatever the relay assigns.
int __wrap_bind(int fd, const struct sockaddr *addr, socklen_t len) {
  (void)fd;
  (void)addr;
  (void)len;
  return 0;
}

// getnameinfo() — reverse lookup, used only by curl's verbose diagnostics. No
// reverse DNS over Wisp; return empty strings so nothing prints garbage.
int __wrap_getnameinfo(const struct sockaddr *sa, socklen_t salen, char *host,
                       socklen_t hostlen, char *serv, socklen_t servlen, int flags) {
  (void)sa;
  (void)salen;
  (void)flags;
  if (host && hostlen) host[0] = 0;
  if (serv && servlen) serv[0] = 0;
  return 0;
}

// ── getaddrinfo / freeaddrinfo (DNS over Wisp) ───────────────────────────────
// curl resolves the host, then connect()s to the returned sockaddr. We do the
// A lookup over Wisp (yore_sock_resolve) and hand back one IPv4 result; connect()
// reads the IP back out of the sockaddr. A literal dotted-quad host skips the
// lookup.

int __wrap_getaddrinfo(const char *node, const char *service,
                       const struct addrinfo *hints, struct addrinfo **res) {
  if (!node || !res) return EAI_NONAME;

  struct in_addr ina;
  if (inet_pton(AF_INET, node, &ina) != 1) {
    // Not a literal IP → resolve over Wisp.
    char ipbuf[64];
    int n = yore_sock_resolve(node, (int)strlen(node), ipbuf, (int)sizeof(ipbuf) - 1);
    if (n <= 0) return EAI_NONAME;
    ipbuf[n] = 0;
    if (inet_pton(AF_INET, ipbuf, &ina) != 1) return EAI_FAIL;
  }

  int port = 0;
  if (service && *service) {
    // Numeric service only (curl always passes the numeric port).
    port = atoi(service);
  }

  struct sockaddr_in *sin = (struct sockaddr_in *)calloc(1, sizeof *sin);
  if (!sin) return EAI_MEMORY;
  sin->sin_family = AF_INET;
  sin->sin_port = htons((uint16_t)port);
  sin->sin_addr = ina;

  struct addrinfo *ai = (struct addrinfo *)calloc(1, sizeof *ai);
  if (!ai) {
    free(sin);
    return EAI_MEMORY;
  }
  ai->ai_family = AF_INET;
  ai->ai_socktype = hints && hints->ai_socktype ? hints->ai_socktype : SOCK_STREAM;
  ai->ai_protocol = hints && hints->ai_protocol ? hints->ai_protocol : IPPROTO_TCP;
  ai->ai_addrlen = sizeof *sin;
  ai->ai_addr = (struct sockaddr *)sin;
  ai->ai_canonname = NULL;
  ai->ai_next = NULL;
  *res = ai;
  return 0;
}

void __wrap_freeaddrinfo(struct addrinfo *res) {
  while (res) {
    struct addrinfo *next = res->ai_next;
    free(res->ai_addr);
    free(res);
    res = next;
  }
}
