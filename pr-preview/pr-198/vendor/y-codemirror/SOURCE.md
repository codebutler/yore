# Vendored y-codemirror.next — provenance

Vendored by `vendor/build.sh` on 2026-05-28T02:29:43.646Z.

**Do not hand-edit `y-codemirror.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `y-codemirror.next` | 0.3.5 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `y-codemirror.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
