# Vendored tcpip, @tcpip/dhcp, @tcpip/dns, @tcpip/v86 — provenance

Vendored by `vendor/build.sh` on 2026-12-24T11:14:06.391Z.

**Do not hand-edit `tcpip.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `tcpip` | 0.4.0 |
| `@tcpip/dhcp` | 0.3.0 |
| `@tcpip/dns` | 0.3.0 |
| `@tcpip/v86` | 0.2.4 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `tcpip.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```

## Downstream fork build

The npm versions above only bootstrap dependency installation. `build-js.sh`
replaces their dist directories with builds from Eric's `codebutler/tcpip.js`
fork at the exact commit recorded in that script. `build-wasm.sh` builds the
same commit. pc applies no local tcpip.js source or binary patch stack.

