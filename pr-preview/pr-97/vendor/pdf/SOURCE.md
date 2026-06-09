# Vendored jspdf, html2canvas — provenance

Vendored by `vendor/build.sh` on 2026-05-26T13:40:35.147Z.

**Do not hand-edit `pdf.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `jspdf` | 2.5.2 |
| `html2canvas` | 1.4.1 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `pdf.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
