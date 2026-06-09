# Vendored @tanstack/table-core — provenance

Vendored by `vendor/build.sh` on 2026-05-24T13:57:49.569Z.

**Do not hand-edit `tanstack-table.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `@tanstack/table-core` | 8.21.3 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `tanstack-table.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
