# Vendored @dectalk/dectalk — provenance

Vendored by `vendor/build.sh` on 2026-10-05T19:38:31.616Z.

**Do not hand-edit `dectalk.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `@dectalk/dectalk` | 1.0.4 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `dectalk.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
