# Vendored ghostty-web — provenance

Vendored by `vendor/build.sh` on 2026-06-09T18:57:46.465Z.

**Do not hand-edit `ghostty.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `ghostty-web` | 0.4.0 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `ghostty.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
