# Vendored zod — provenance

Vendored by `vendor/build.sh` on 2026-06-30T17:37:57.646Z.

**Do not hand-edit `zod.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `zod` | 4.0.5 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `zod.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
