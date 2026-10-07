# Vendored @lezer/json, @lezer/html, @lezer/markdown, @lezer/javascript, @lezer/css, @lezer/highlight, @lezer/common, @lezer/lr — provenance

Vendored by `vendor/build.sh` on 2026-10-05T01:39:21.707Z.

**Do not hand-edit `editor-language.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `@lezer/json` | 1.0.3 |
| `@lezer/html` | 1.3.13 |
| `@lezer/markdown` | 1.6.4 |
| `@lezer/javascript` | 1.5.4 |
| `@lezer/css` | 1.3.3 |
| `@lezer/highlight` | 1.2.3 |
| `@lezer/common` | 1.5.2 |
| `@lezer/lr` | 1.4.10 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `editor-language.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
