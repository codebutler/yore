# Vendored  — provenance

Vendored by `vendor/build.sh` on 2026-05-29T13:56:03.324Z.

**Do not hand-edit `yoga-grid.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|


Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `yoga-grid.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
