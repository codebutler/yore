# Vendored yoga-layout — provenance

Vendored by `vendor/build.sh` on 2026-05-29T13:38:37.000Z.

**Do not hand-edit `yoga-spike.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `yoga-layout` | 3.2.1 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `yoga-spike.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
