# Vendored @noble/hashes — provenance

Vendored by `vendor/build.sh` on 2026-12-07T12:49:36.217Z.

**Do not hand-edit `noble-hashes.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `@noble/hashes` | 2.5.0 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `noble-hashes.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
