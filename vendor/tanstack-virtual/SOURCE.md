# Vendored @tanstack/virtual-core — provenance

Vendored by `vendor/build.sh` on 2026-06-23T04:04:32.204Z.

**Do not hand-edit `tanstack-virtual.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `@tanstack/virtual-core` | 3.17.1 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `tanstack-virtual.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
