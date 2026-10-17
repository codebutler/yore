# Vendored @mlc-ai/web-llm, @browser-ai/web-llm — provenance

Vendored by `vendor/build.sh` on 2026-10-17T17:19:26.841Z.

**Do not hand-edit `web-llm.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `@mlc-ai/web-llm` | 0.2.83 |
| `@browser-ai/web-llm` | 2.1.7 |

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
