# Vendored @xterm/xterm, @xterm/addon-fit — provenance

Vendored by `vendor/build.sh` on 2026-06-09T17:42:32.096Z.

**Do not hand-edit `xterm.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `@xterm/xterm` | 6.0.0 |
| `@xterm/addon-fit` | 0.11.0 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `xterm.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
