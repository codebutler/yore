# Vendored @codemirror/state, @marijn/find-cluster-break — provenance

Vendored by `vendor/build.sh` on 2026-10-05T01:27:09.533Z.

**Do not hand-edit `editor-state.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `@codemirror/state` | 6.6.0 |
| `@marijn/find-cluster-break` | 1.0.2 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `editor-state.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
