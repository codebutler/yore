# Vendored @js-temporal/polyfill — provenance

Vendored by `vendor/build.sh` on 2026-06-02T22:31:49.474Z.

**Do not hand-edit `temporal.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `@js-temporal/polyfill` | 0.5.1 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `temporal.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
