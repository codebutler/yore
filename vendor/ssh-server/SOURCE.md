# ssh-server (Go → WASM)

OpenSSH-compatible **SSH server** (`golang.org/x/crypto/ssh`) compiled to
`GOOS=js GOARCH=wasm` for pc's shell-server. The browser cannot `listen()`; JS
accepts vnet TCP on `:22` and hands each duplex to `serve()`.

## Artifacts

| File | Role |
|------|------|
| `ssh-server.wasm` | Go SSH server |
| `wasm_exec.js` | Go JS↔WASM glue (from `$GOROOT/misc/wasm/`) |
| `main.go` | `serve` / `generateHostKey` exports |
| `build.sh` | Rebuild |

## Rebuild

Requires Go ≥ 1.22:

```bash
bash vendor/ssh-server/build.sh
```

## Runtime API (`globalThis.__cbSshServer`)

- `generateHostKey()` → `{ pem }` RSA host key PEM
- `serve({ hostKeyPem, password?, read, write, close, onShell })` → `Promise`

`onShell(session)` receives `{ cols, rows, write, onData, onResize, close }` to
bridge into `openShSession`. Empty `password` enables `NoClientAuth` (LAN-trust).

## License

Go runtime / `wasm_exec.js`: BSD. `golang.org/x/crypto`: BSD.
