# Vendored @bjorn3/browser_wasi_shim — provenance

Vendored by `vendor/build.sh` on 2026-06-10T11:44:45.421Z.

**Do not hand-edit `wasi.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `@bjorn3/browser_wasi_shim` | 0.4.2 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `wasi.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
