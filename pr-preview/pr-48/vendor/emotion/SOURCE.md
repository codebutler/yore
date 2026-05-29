# Vendored @emotion/css, @emotion/cache — provenance

Vendored by `vendor/build.sh` on 2026-05-29T12:50:48.048Z.

**Do not hand-edit `emotion.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `@emotion/css` | 11.13.5 |
| `@emotion/cache` | 11.14.0 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `emotion.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
