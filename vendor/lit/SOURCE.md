# Vendored lit — provenance

Vendored by `vendor/build.sh` on 2026-05-28T14:42:19.542Z.

**Do not hand-edit `lit.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `lit` | 3.3.3 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `lit.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
