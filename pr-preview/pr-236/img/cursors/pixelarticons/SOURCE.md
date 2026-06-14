# Pixelarticons Cursors

Pixel-style cursor pack sourced from
<https://pixelarticons.com/free/svg-cursors/>.

Same author/family as `img/icons/pixelarticons/` but the cursor set is
distributed separately (not via the `pixelarticons` npm package), so it
lives in its own folder.

Contents:

- `svg/` — original SVGs from upstream, mixed `24×24` and `32×32`
  viewBoxes. **Don't hand-edit.** This is the canonical source.
- `svg-cursor/` — generated copies with `width`/`height` capped at 24px
  (aspect preserved). `viewBox` is left untouched so the browser scales
  the pixel art down. Produced by `build-cursor-svgs.py` — re-run after
  touching `svg/`.

`css/cursors.css` consumes `svg-cursor/`. CSS-cursor sizing comes from
the file's intrinsic `width`/`height` (there is no author-side override
for `cursor: url(...)`), so capping happens at the file level.

For each base name (e.g. `default`, `pointer`, `wait`) the pack often
ships **two visual variants**:

- `<name>.svg` — light-theme default: white interior, black outline.
- `<name>-dark.svg` — dark-theme variant: black interior, white outline.

`css/cursors.css` uses the plain variant in light mode and flips to the
`-dark` variant under `@media (prefers-color-scheme: dark)`. Some shapes
(`text`, all `*-resize`, `crosshair`, `move`, the rotate handles) only
ship one variant — used as-is in both modes.
