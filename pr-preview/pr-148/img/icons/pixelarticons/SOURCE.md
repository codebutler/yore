# Vendored pixelarticons — provenance

Vendored by `img/icons/pixelarticons/build.sh` on 2026-05-21T12:24:57Z.

**Do not hand-edit the top-level `*.svg` files — re-run `build.sh` instead.**
The script is the source of truth. Hand-edits are silently clobbered on
the next re-vendor.

- Upstream: https://github.com/halfmage/pixelarticons
- npm:      https://www.npmjs.com/package/pixelarticons
- Version:  2.1.1
- Tarball:  pixelarticons-2.1.1.tgz (shasum 5abf8701ddde09eba17a4065f14370bf91aead05)
- License:  MIT (see LICENSE)
- Count:    813 SVGs at the top level

Layout:
- `*.svg`  — the upstream icon set from `package/svg/` in the npm tarball.
- `v1/`    — four icons backported from v1.8.2 (pause, prev, next,
  volume-x) that upstream dropped in v2. Not managed by this script; edit
  by hand if v1 is ever re-vendored.

Reproduce:
```
img/icons/pixelarticons/build.sh                              # default version
PIXELARTICONS_VERSION=2.1.1 img/icons/pixelarticons/build.sh
```

After re-vendoring, re-run `scripts/build-icon-manifest.py` so the Glyphs
app picks up additions/removals.
