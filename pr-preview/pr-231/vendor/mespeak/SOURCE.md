# Vendored mespeak — provenance

Vendored by `vendor/build.sh` on 2026-05-26T14:23:18.447Z.

**Do not hand-edit `mespeak.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `mespeak` | 2.0.2 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `mespeak.mjs` — bundled output, self-contained (config + en-US voice + the asm.js eSpeak engine all inlined; no runtime fetches).
- `LICENSE`     — upstream license (GPL).
- `build.json`  — package list + required export symbols.

Reproduce:
```
vendor/build.sh
```
