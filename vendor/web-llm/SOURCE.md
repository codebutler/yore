# Vendored @mlc-ai/web-llm, @browser-ai/web-llm, ai, zod — provenance

Vendored by `vendor/build.sh` on 2026-05-23T13:57:14.758Z.

**Do not hand-edit `web-llm.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `@mlc-ai/web-llm` | 0.2.83 |
| `@browser-ai/web-llm` | 2.1.7 |
| `ai` | 6.0.0 |
| `zod` | 4.0.5 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `web-llm.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
