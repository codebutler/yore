# Vendored stylis — provenance

Vendored by `vendor/build.sh` on 2026-07-12T04:14:14.326Z.

**Do not hand-edit `stylis.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `stylis` | 4.4.0 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `stylis.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
