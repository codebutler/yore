# Vendored bash-parser — provenance

Vendored by `vendor/build.sh` on 2026-06-09T14:46:02.114Z.

**Do not hand-edit `bash-parser.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `bash-parser` | 0.5.0 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `bash-parser.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
