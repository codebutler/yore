# Vendored lightningcss-wasm — provenance

Vendored by `vendor/build.sh` on 2026-05-29T19:18:25.461Z.

**Do not hand-edit `lightningcss.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `lightningcss-wasm` | 1.30.1 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `lightningcss.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
