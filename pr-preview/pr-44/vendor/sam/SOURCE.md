# Vendored sam-js — provenance

Vendored by `vendor/build.sh` on 2026-05-26T13:15:20.277Z.

**Do not hand-edit `sam.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `sam-js` | 0.3.1 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `sam.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
