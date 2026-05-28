# Vendored @codemirror/state, @codemirror/view, @codemirror/language, @codemirror/commands, @lezer/highlight — provenance

Vendored by `vendor/build.sh` (CodeMirror 6, lean build) — bundled to a
self-contained ESM module; pc has no app-level build step.

**Do not hand-edit `codemirror.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `@codemirror/state` | 6.6.0 |
| `@codemirror/view` | 6.43.0 |
| `@codemirror/language` | 6.12.3 |
| `@codemirror/commands` | 6.10.3 |
| `@lezer/highlight` | 1.2.3 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `codemirror.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for the verifier).

Reproduce:
```
vendor/build.sh
```
