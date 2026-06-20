# Vendored pdfjs-dist — provenance

Vendored by `vendor/build.sh` on 2026-05-26T12:31:05.433Z.

**Do not hand-edit `pdfjs.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `pdfjs-dist` | 5.7.284 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `pdfjs.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
