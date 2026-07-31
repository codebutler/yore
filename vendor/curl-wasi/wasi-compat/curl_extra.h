/* curl_extra.h — force-included (-include) into every curl TU. Declares the
 * handful of constants wasi-libc's socket/poll headers omit but curl references
 * unconditionally. All are inert under the yore_net.c bridge (no real IP stack),
 * present only so curl compiles. Mirrors vendor/busybox/wasi-compat/wasi_extra.h's
 * role for the busybox port. */
#ifndef _CURL_WASI_EXTRA_H
#define _CURL_WASI_EXTRA_H

#ifndef SOL_IP
#define SOL_IP 0
#endif
/* POLLPRI (out-of-band data) — wasi-libc has no such concept and omits it, but
 * curl's post-poll error check reads `revents & (POLLERR|POLLHUP|POLLPRI)`.
 * It MUST be a bit distinct from wasi-libc's POLLOUT (0x002!) or every writable
 * socket would read as a POLLPRI error and connect() would "fail". Pick a free
 * high bit that yore_net.c never sets. */
#ifndef POLLPRI
#define POLLPRI 0x0008
#endif

/* PF_* address-family aliases (AF_* come from wasi-libc's sys/socket.h). */
#ifndef PF_UNSPEC
#define PF_UNSPEC 0
#define PF_INET 1
#define PF_INET6 2
#endif

/* Socket-option / ioctl / getaddrinfo constants wasi-libc omits — inert under
 * the yore_net.c bridge (it accepts-and-ignores options, and answers SO_ERROR 0),
 * present only so curl + yore_net.c compile. */
#ifndef SO_ERROR
#define SO_ERROR 4
#endif
#ifndef FIONBIO
#define FIONBIO 0x5421
#endif
#ifndef EAI_MEMORY
#define EAI_MEMORY -10
#endif
#ifndef EAI_FAMILY
#define EAI_FAMILY -6
#endif

#endif /* _CURL_WASI_EXTRA_H */
