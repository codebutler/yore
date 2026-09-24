# Vendored yaml — provenance

Vendored by `vendor/build.sh` on 2026-09-24T21:10:07.557Z.

**Do not hand-edit `yaml.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `yaml` | 2.9.1 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `yaml.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
