---
paths:
  - "img/icons/**"
  - "css/icons.css"
---

# Icons — sets, attribution, and the manifest

(The always-on principles — SVG only / never emoji, one icon one meaning per toolbar, new custom icons go in `img/icons/yore/` — live in CLAUDE.md § Icons. This file is the workflow detail.)

- Primary set: `img/icons/pixelarticons/` (retro pixel style — matches the OS aesthetic; Pixelarticons v2.1.1 — vendored from npm via `img/icons/pixelarticons/build.sh`, do not hand-edit top-level SVGs). `img/icons/pixelarticons/v1/` holds four upstream icons (pause/prev/next/volume-x) backported from v1.8.2 — same author, dropped from v2.
- Secondary: `img/icons/hackernoon/`, `img/icons/noun-project/`, `img/icons/dotto/` (kept in separate folders so attribution stays clean). `dotto/` is CC BY-SA 4.0 and viral, so anything that uses it must keep the attribution + license intact.
- **Adding a Noun Project icon** (CC BY 3.0 — attribution required wherever the icon appears):
  1. Download the SVG from Noun Project. Keep the original filename (`noun-<slug>-<id>.svg`) handy — the `<id>` is the icon's permanent ID.
  2. Move it to `img/icons/noun-project/<slug>.svg` (drop the `noun-` prefix and the `-<id>` suffix). The original `<text>` element inside has the embedded creator credit — strip it so the mask renders cleanly.
  3. Add an entry to `img/icons/noun-project/attribution.json`:
     ```json
     "<slug>.svg": { "name": "<Display Name>", "creator": "<Creator>", "url": "https://thenounproject.com/icon/<slug>-<id>/" }
     ```
     The `name` + `creator` are visible in the embedded credit text on the original SVG. The `url` is `thenounproject.com/icon/<slug>-<id>/` — same `<id>` as the filename.
  4. Register the name: add `"<slug>": "img/icons/<set>/<slug>.svg"` to `ICON_ASSETS` in `sdk/platform/renderer/icon-assets.ts`, then run `bun scripts/renderer/build-icon-vectors.mjs` and commit the regenerated `icon-vectors.ts` (`bun run typecheck` fails on a stale one). `px-<slug>` resolves to that key. (`css/icons.css` is gone.)
  5. The Glyphs app reads `attribution.json` and surfaces the credit in its statusbar (formatted per Noun Project's spec: `"<Name>" icon by <Creator> from Noun Project CC BY 3.0`, with "Noun Project" hyperlinked to the icon page). Missing entries show as `(attribution missing)` — the JSON is the only place the credit needs to live; do NOT also paste the line into the README.
- `img/icons/yore/` is for sprites we draw ourselves (favicons, app sprites, gaps in upstream). **New custom icons go here, never inside a vendored set folder.**
- **After adding/removing/renaming any icon file** in `img/icons/<set>/`, run `python3 scripts/build-icon-manifest.py` and commit the updated `img/icons/manifest.json`. The Glyphs app reads the manifest to enumerate each set — without the rebuild, your new icon doesn't show up in the grid and you'll waste time wondering why. The script is deterministic (sorts entries) so re-running on a clean tree produces no diff.
- Registry entries set `icon: 'px-foo'` (px-class hint, see `app-registry.js` header comment). All `px-` names resolve through `ICON_ASSETS` in `sdk/platform/renderer/icon-assets.ts` (the `px-` prefix is stripped).
