# Vendored ses — provenance

Vendored by `vendor/build.sh` on 2026-06-06T00:32:43.709Z.

**Do not hand-edit `ses.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `ses` | 1.10.0 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `ses.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
