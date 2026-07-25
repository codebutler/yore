# Vendored @noble/secp256k1 — provenance

Vendored by `vendor/build.sh` on 2026-07-24T17:05:45.370Z.

**Do not hand-edit `noble-secp.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `@noble/secp256k1` | 3.1.0 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `noble-secp.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
