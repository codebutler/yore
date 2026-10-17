# Vendored ai, zod — provenance

Vendored by `vendor/build.sh` on 2026-10-17T17:19:25.724Z.

**Do not hand-edit `ai.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `ai` | 6.0.0 |
| `zod` | 4.0.5 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `ai.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
