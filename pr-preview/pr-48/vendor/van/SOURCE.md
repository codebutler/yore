# Vendored vanjs-core, vanjs-ext — provenance

Vendored by `vendor/build.sh` on 2026-05-28T05:50:57.580Z.

**Do not hand-edit `van.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `vanjs-core` | 1.6.0 |
| `vanjs-ext` | 0.6.3 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `van.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
