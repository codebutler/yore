# Vendored tcpip, @tcpip/dhcp, @tcpip/dns, @tcpip/v86 — provenance

Vendored by `vendor/build.sh` on 2026-07-24T11:46:32.853Z.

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

## Local source patches (not plain npm)

- **wasm:** `tcpip.wasm` is rebuilt from upstream C with lwIP fixes — see
  `WASM-PATCH.md` + `build-wasm.sh` + `wasm-patches/`.
- **JS (`@tcpip/dhcp`):** DHCPINFORM/DECLINE support is a TypeScript source
  patch, not a minified `bun patch` — see `JS-PATCH.md` + `build-js.sh` +
  `js-patches/` + `dhcp-overlay/`. `vendor/build.sh` applies the overlay
  before bundling.

