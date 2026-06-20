# vendor/tuxracer

Extreme Tux Racer, via **TuxRacer.js** — a TypeScript/WebGL2 browser port.

- Upstream: https://github.com/ebbejan/tux-racer-js
- License: GPL (engine + assets, inherited from Extreme Tux Racer)
- `tuxracer.mjs` — minified Vite library build of the patched `src/main.ts`,
  exporting `startGame(options)` instead of running eagerly on import. Named
  `.mjs` and minified to match the other vendored ES bundles.
- `assets/` — copied verbatim from the upstream `public/assets/` (courses,
  skyboxes, music, sounds, textures, models, items, HUD images).

## Rebuild

```bash
git clone https://github.com/ebbejan/tux-racer-js.git
cd tux-racer-js
# apply the patches below, then:
npm install
npm run build          # → dist/tuxracer.mjs + dist/assets/  (vite.config has build.minify enabled)
cp dist/tuxracer.mjs    <repo>/vendor/tuxracer/tuxracer.mjs
cp -r dist/assets       <repo>/vendor/tuxracer/assets
# prepend a ts-nocheck so the project typechecker skips the bundle
sed -i '1i // @ts-nocheck' <repo>/vendor/tuxracer/tuxracer.mjs
```

## Patches (minimal, kept small on purpose)

1. **`vite.config.js`** — switched to a `build.lib` config (ES format, single
   file `tuxracer.mjs`, `inlineDynamicImports`, `build.minify` enabled) so the
   output is a minified, importable module rather than an `index.html`-driven
   app. `base: "./"` kept.

2. **`src/main.ts`** — the top-level side effects (canvas lookup, RAF loop,
   page-navigation on game-over, URL-param course/env selection) were wrapped
   into an exported `async function startGame(options)` that returns a
   `{ stop() }` handle (cancels the RAF loop on quit). Game-over now restarts
   in place with a random course/environment instead of navigating the page.
   A `globalThis.__TUX_ASSET_BASE__` is set from `options.assetBase`.

3. **Asset paths** — every `fetch("assets/…")` / audio `src` literal across
   `src/game/**` was prefixed with `${globalThis.__TUX_ASSET_BASE__ ?? ""}` so
   the embedder can point asset loads at `vendor/tuxracer/assets/` (the page
   lives at `/`, not inside the vendor dir, so bare relative paths would 404).

The host app (`js/apps/tuxracer/`) shims `document.getElementById` for the
game's element IDs (`game-canvas`, `game-speed-canvas`,
`game-touch-stick-canvas`, and the HUD spans) so the engine finds them inside
the cb-window shadow root, and passes `assetBase: "vendor/tuxracer/"`.
