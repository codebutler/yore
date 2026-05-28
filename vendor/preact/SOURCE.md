# Vendored preact, htm — provenance

Vendored by `vendor/build.sh` on 2026-05-28T14:30:44.306Z.

**Do not hand-edit `preact.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `preact` | 10.29.2 |
| `htm` | 3.1.1 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `preact.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
