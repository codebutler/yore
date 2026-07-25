# ssh-client (Go → WASM)

OpenSSH-compatible **SSH client** (`golang.org/x/crypto/ssh`) compiled to
`GOOS=js GOARCH=wasm` for pc's shell. The browser cannot `connect()` from Go
directly; JS dials via `vnet.hostConnect` and hands the duplex to `dial()`.

Companion to `vendor/ssh-server/` (shell-server's vnet `:22`).

## Artifacts

| File | Role |
|------|------|
| `ssh-client.wasm` | Go SSH client |
| `wasm_exec.js` | Go JS↔WASM glue (from `$GOROOT`) |
| `main.go` | `dial` export |
| `build.sh` | Rebuild |

## Rebuild

Requires Go ≥ 1.22:

```bash
bash vendor/ssh-client/build.sh
```

## Runtime API (`globalThis.__cbSshClient`)

- `dial({ user, password?, cols, rows, read, write, close, onData, onClose, stdinRead })` → `Promise`

`read`/`write`/`close` are the TCP duplex. `stdinRead`/`onData` bridge the
terminal. Host key verification is insecure-by-design (LAN-trust, same posture
as shell-server's `NoClientAuth`).

## License

Go runtime / `wasm_exec.js`: BSD. `golang.org/x/crypto`: BSD.
