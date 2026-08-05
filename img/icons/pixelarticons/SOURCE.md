# Vendored pixelarticons — provenance

Vendored by `img/icons/pixelarticons/build.sh` on 2026-08-05T04:59:51Z.

**Do not hand-edit the top-level `*.svg` files — re-run `build.sh` instead.**
The script is the source of truth. Hand-edits are silently clobbered on
the next re-vendor.

- Upstream: https://github.com/halfmage/pixelarticons
- npm:      https://www.npmjs.com/package/pixelarticons
- Version:  2.2.0
- Tarball:  pixelarticons-2.2.0.tgz (shasum 01274db680e8f82e8356fc9067e1eba564fb3f64)
- License:  MIT (see LICENSE)
- Count:    877 SVGs at the top level

Layout:
- `*.svg`  — the upstream icon set from `package/svg/` in the npm tarball.
- `v1/`    — four icons backported from v1.8.2 (pause, prev, next,
  volume-x) that upstream dropped in v2. Not managed by this script; edit
  by hand if v1 is ever re-vendored.

Reproduce:
```
img/icons/pixelarticons/build.sh                              # default version
PIXELARTICONS_VERSION=2.2.0 img/icons/pixelarticons/build.sh
```

After re-vendoring, re-run `scripts/build-icon-manifest.py` so the Glyphs
app picks up additions/removals.
