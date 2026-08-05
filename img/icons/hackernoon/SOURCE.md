# Vendored HackerNoon Pixel Icon Library — provenance

Vendored by `img/icons/hackernoon/build.sh` on 2026-08-05T04:59:13Z.

**Do not hand-edit the `*.svg` files — re-run `build.sh` instead.** The
script is the source of truth; hand-edits are silently clobbered on the next
re-vendor.

- Upstream: https://github.com/hackernoon/pixel-icon-library
- npm:      https://www.npmjs.com/package/@hackernoon/pixel-icon-library
- Version:  1.1.0
- Tarball:  pixel-icon-library-1.1.0.tgz (shasum fc0bcee2e815baa3b9f3cb91365c75f3169ea476)
- License:  MIT (see LICENSE)
- Count:    578 SVGs across brands/, purcats/, regular/, solid/

Each SVG is normalized on the way in (`normalize.py`): upstream mixes
Illustrator and Figma exports, and the Figma ones bake `fill="black"` into
every shape, which defeats the CSS-mask recoloring in `js/base-sheet.ts`.
Normalizing strips those fills and the background rects, and gives every file
one root shape: `<svg id="<stem>" xmlns=… viewBox=…>`.

Reproduce:
```
img/icons/hackernoon/build.sh                                          # default version
HACKERNOON_ICONS_VERSION=1.1.0 img/icons/hackernoon/build.sh
```

After re-vendoring, re-run `scripts/build-icon-manifest.py` so the Glyphs
app picks up additions/removals.
