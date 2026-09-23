# Vendored @codemirror/state, @codemirror/view, @codemirror/language, @codemirror/commands, @codemirror/search, @codemirror/autocomplete, @codemirror/lint, @codemirror/lang-markdown, @codemirror/lang-html, @codemirror/lang-json, @lezer/highlight, @lezer/common — provenance

Vendored by `vendor/build.sh` on 2026-09-23T20:01:03.988Z.

**Do not hand-edit `codemirror.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `@codemirror/state` | 6.6.0 |
| `@codemirror/view` | 6.43.0 |
| `@codemirror/language` | 6.12.3 |
| `@codemirror/commands` | 6.10.3 |
| `@codemirror/search` | 6.7.2 |
| `@codemirror/autocomplete` | 6.20.3 |
| `@codemirror/lint` | 6.9.7 |
| `@codemirror/lang-markdown` | 6.3.4 |
| `@codemirror/lang-html` | 6.4.10 |
| `@codemirror/lang-json` | 6.0.2 |
| `@lezer/highlight` | 1.2.3 |
| `@lezer/common` | 1.5.2 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `codemirror.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
