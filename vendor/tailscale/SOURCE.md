# tailscale (Go → WASM)

Tailscale userspace WireGuard + control-plane + DERP-over-WebSocket engine
(`tailscale.com` v1.82.0) compiled to `GOOS=js GOARCH=wasm` for Yore's virtual
network (`sdk/system/vnet.ts`).

Unlike upstream `cmd/tsconnect/wasm`, this build omits gVisor `netstack` and
binds a raw-IP `wireguard-go/tun.Device` directly to JavaScript so Yore's lwIP
stack (`vendor/tcpip/tcpip.mjs`) remains the single TCP/IP stack for host apps
and guest VMs alike.

## Artifacts

| File | Role |
|------|------|
| `tailscale.wasm.gz` | Gzipped Go Tailscale engine (~7.3 MB; decompressed on demand in worker) |
| `wasm_exec.js` | Go JS↔WASM glue (from `$GOROOT`) |
| `main.go` | Raw-IP TUN + `ipnlocal` export (`globalThis.__yoreTailscale`) |
| `build.sh` | Rebuild |

## Rebuild

Requires Go ≥ 1.24:

```bash
bash vendor/tailscale/build.sh
```

## License

Tailscale (`tailscale.com`): BSD-3-Clause.
`github.com/tailscale/wireguard-go`: MIT.
Go runtime / `wasm_exec.js`: BSD-3-Clause.
