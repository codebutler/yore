# Vendored @codemirror/autocomplete, @codemirror/lang-css, @codemirror/lang-html, @codemirror/lang-javascript, @codemirror/lang-json, @codemirror/lang-markdown, @codemirror/language, @codemirror/state, @codemirror/view, @lezer/common, @lezer/css, @lezer/highlight, @lezer/html, @lezer/javascript, @lezer/json, @lezer/lr, @lezer/markdown, @marijn/find-cluster-break, crelt, style-mod, w3c-keyname — provenance

Vendored by `vendor/build.sh` on 2026-10-05T14:22:25.937Z.

**Do not hand-edit `editor-indent.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `@codemirror/autocomplete` | 6.20.3 |
| `@codemirror/lang-css` | 6.3.1 |
| `@codemirror/lang-html` | 6.4.10 |
| `@codemirror/lang-javascript` | 6.2.5 |
| `@codemirror/lang-json` | 6.0.2 |
| `@codemirror/lang-markdown` | 6.3.4 |
| `@codemirror/language` | 6.12.3 |
| `@codemirror/state` | 6.6.0 |
| `@codemirror/view` | 6.43.0 |
| `@lezer/common` | 1.5.2 |
| `@lezer/css` | 1.3.3 |
| `@lezer/highlight` | 1.2.3 |
| `@lezer/html` | 1.3.13 |
| `@lezer/javascript` | 1.5.4 |
| `@lezer/json` | 1.0.3 |
| `@lezer/lr` | 1.4.10 |
| `@lezer/markdown` | 1.6.4 |
| `@marijn/find-cluster-break` | 1.0.2 |
| `crelt` | 1.0.7 |
| `style-mod` | 4.1.4 |
| `w3c-keyname` | 2.2.8 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `editor-indent.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
