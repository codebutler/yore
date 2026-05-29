# Vendored css-tree — provenance

Vendored by `vendor/build.sh` on 2026-05-29T14:45:37.250Z.

**Do not hand-edit `csstree.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `css-tree` | 3.1.0 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `csstree.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
