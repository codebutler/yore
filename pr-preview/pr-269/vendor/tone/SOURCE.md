# Vendored tone — provenance

Vendored by `vendor/build.sh` on 2026-06-09T18:05:59.998Z.

**Do not hand-edit `tone.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `tone` | 15.1.22 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `tone.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
