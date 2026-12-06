# Vendored curl.wasm — provenance

Real **[curl](https://curl.se) 8.11.1** + **[mbedTLS](https://github.com/Mbed-TLS/mbedtls) 3.6.6**
compiled to `wasm32-wasi`, with curl's BSD-sockets layer redirected at link time
to the **cb net bridge** so the terminal's `curl` reaches the network through the
**vnet lwIP stack** (`js/vnet/`) — LAN destinations reach Machines guests, off-LAN
ones egress the wan0 TUN over Wisp, one router for everything. curl's TLS + HTTP
engine runs unmodified INSIDE the wasm; only the transport is bridged — the TLS
handshake happens in-wasm, so the relay only ever sees ciphertext.

| | |
|---|---|
| Upstream | curl 8.11.1 (curl.se) · mbedTLS 3.6.6 (Ubuntu `mbedtls_3.6.6.orig`) |
| Target | `wasm32-wasi` (preview1) |
| TLS backend | mbedTLS (HTTPS end-to-end; no OpenSSL) |
| Protocols | `http https` (`-DHTTP_ONLY=ON`; no ftp/smtp/… ) |
| `curl.wasm` | ~1.4 MB |
| `cacert.pem` | Mozilla CA bundle (curl.se/ca), served to the guest at `/etc/ssl/cert.pem` |
| License | curl license (see `LICENSE`) |

Not multicall: the one applet is `curl` (`applets.json`), mounted on `/bin`
alongside coreutils/busybox/file. Loaded lazily by `js/kernel/wasi/coreutils.ts`
(`loadCurl` / `loadCaBundle`).

## The socket bridge (why a port is needed)

WASI preview1 has **no sockets**. curl's socket layer (`lib/cf-socket.c`,
`lib/hostip.c`) is redirected to `wasi-compat/yore_net.c` at link time via
`-Wl,--wrap=<fn>` for every socket call (`socket`/`connect`/`send`/`recv`/`poll`/
`close`/`getaddrinfo`/…). Each wrapper marshals into a **`yore.sock_*`** wasm
import, which the WASI worker (`js/kernel/wasi/wasi-worker.ts`) forwards over the
futex **net bridge** (`OP.SOCK_*` / `OP.RESOLVE` in `js/kernel/wasi/futex.ts`) to
the main-thread servicer (`js/kernel/wasi/net-bridge.ts`), whose backend
(`js/kernel/wasi/net-backend.ts`) delegates to the vnet stack — `vnet.hostConnect`
routes each socket (LAN via the bridge, off-LAN out the wan0 Wisp terminator) and
`vnet.hostResolve` resolves names via the gateway resolver.

- **Socket fds** are chosen C-side in a high, fixed range (`SOCK_FD_BASE = 500`,
  128 slots) so they never collide with the WASI file-fd table, and stay
  `< FD_SETSIZE` so a stray `select()` fd_set is safe. `close`/`poll`/`fcntl`/
  `ioctl` route socket-range fds to the bridge and delegate everything else to
  the real libc call (`__real_*`).
- **DNS** is `getaddrinfo` → `yore.sock_resolve` → an A lookup over Wisp
  (DNS-over-TCP, universal across relays). A literal dotted-quad host skips it.
- **Optimistic connect**: Wisp has no connect-ack, so `connect()` "succeeds"
  when the stream opens; an unreachable host surfaces as a reset on first recv
  (same model as the Wine winsock bridge, `apps/berrrywine/worker/winsock.ts`).

The editable source is under `wasi-compat/`:
- **`yore_net.c`** — the sockets → `yore.sock_*` bridge (the `__wrap_*` functions).
- **`curl_stubs.c`** — mbedTLS platform hooks (entropy from WASI `getentropy`,
  a monotonic ms clock) + termios stubs (curl's password prompt, unused here).
- **`curl_extra.h`** — force-included constants wasi-libc omits (`SOL_IP`, `PF_*`,
  `SO_ERROR`, `FIONBIO`, and a **non-colliding `POLLPRI`** — wasi-libc's `POLLOUT`
  is `0x002`, the classic `POLLPRI` value, so the two must not clash or every
  writable socket reads as a poll error).
- **`include/`** — shared POSIX header shims, reused from `vendor/busybox/wasi-compat/`.

## Rebuild

Self-contained-WASM subvendor (doom/wren/busybox pattern): no `build.json`, so
`vendor/build.sh` skips it; the committed `curl.wasm` runs as-is. You only need
the toolchain to REBUILD.

```sh
vendor/curl-wasi/build.sh
```

The script auto-detects the toolchain:
- **wasi-sdk 25** (canonical, matches `vendor/busybox`): set `$WASI_SDK` to an
  install.
- **apt** (Ubuntu 24.04+): `apt-get install clang-18 lld llvm wasi-libc
  libclang-rt-18-dev-wasm32` — it assembles a sysroot from
  `/usr/{include,lib}/wasm32-wasi`. **This is how the committed `curl.wasm` was
  built** (wasi-sdk's GitHub release host is unreachable behind the agent proxy).

Sources are fetched from **curl.se** and the **Ubuntu archive mirror** (not
GitHub, whose release host the proxy blocks). The build verifies the final
import surface is exactly `wasi_snapshot_preview1` + the six `yore.sock_*` /
`yore.sock_resolve` bridge imports.

**Never hand-edit `curl.wasm`** — edit `wasi-compat/*` and re-run `build.sh`.

## Testing

- `scripts/e2e/curl-wasi-mock.mjs` — runs the committed `curl.wasm` under Node's
  WASI against a MOCK network implementing the `yore.sock_*` imports (an in-memory
  HTTP server), proving the whole `getaddrinfo → connect → send → poll → recv →
  close` path + HTTP parsing without a live relay. CI-safe (no network).
- A real relay is exercised by hand via `scripts/e2e/wisp-uplink.mjs` (the Wisp
  client itself); the sandbox can't reach a live Wisp gateway.
