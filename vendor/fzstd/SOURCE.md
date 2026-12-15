# Vendored fzstd — provenance

Vendored by `vendor/build.sh` on 2026-12-15T22:16:44.360Z.

**Do not hand-edit `fzstd.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `fzstd` | 0.1.1 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `fzstd.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
