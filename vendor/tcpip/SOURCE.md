# Vendored tcpip, @tcpip/dhcp, @tcpip/dns, @tcpip/v86 — provenance

Vendored by `vendor/build.sh` on 2026-06-21T15:43:03.684Z.

**Do not hand-edit `tcpip.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `tcpip` | * |
| `@tcpip/dhcp` | * |
| `@tcpip/dns` | * |
| `@tcpip/v86` | * |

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
