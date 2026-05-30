# pc-ui-canvas

Canvas-rendering backend for **pc-ui**. Apps written against
`"pc-ui"` widgets can run unchanged against this backend; the host
page picks DOM or canvas via the import map.

## Status — parked

**This backend is exploratory, not production.** It existed to prove
the pc-ui abstraction can target more than one renderer. With the
universal-widget layer + the createRenderer + h() factoring in place,
that's done.

We're not investing further in the canvas-side paint engine. New
widget features land in `js/lib/pc-ui/`; new paint features for
canvas (border-image edge cases, text shaping, advanced gradients,
etc.) are on indefinite hold. The DOM backend is the production
target.

## What still works

- `canvas-demo.html` mounts `calc` through this backend as a sanity
  check that the abstraction still holds. Run via `python3
dev-server.py 8888` and visit `/canvas-demo.html`.
- WPT visual-conformance pipeline in `scripts/wpt/` runs Skia
  renders against committed Chromium baselines.
- All `js/lib/pc-ui-canvas/` files remain functional; pc-ui apps
  pointed here via the import map continue to render.

## When this might un-park

- A second non-DOM target lands (native, WebGL game, ASCII test
  renderer, etc.) — the universal-renderer abstraction earns its
  keep, and the canvas paint engine becomes the second reference
  implementation worth keeping current with the widget set.
- A serious need for canvas-accelerated rendering in production
  (high-FPS dashboard, complex visualization). Today the DOM
  backend's perf is adequate everywhere.

## Layout

```
pc-ui-canvas/
  define-app.js     pc-shell integration — cb-window with a Skia surface
  renderer.js       Solid universal createRenderer + bound h()
  paint.js          tree → Skia draw commands
  yoga-bind.js      style props → Yoga setters; layout measure funcs
  layout.js         single-pass yoga.calculateLayout entry
  hit-test.js       point-in-rect walk for mouse routing
  css-parse.js      lightningcss wrapper + typed-value helpers
  skia.js           CanvasKit-wasm init + font registry
  scheduler.js      rAF-coalesced repaint queue
  icon-cache.js     SVG icon load + paths
  image-cache.js    raster image load
  svg-icon.js       SVG path parser
  use-key-handler.js  keyboard input bridge (mirror of pc-ui-dom)
  active-win.js     per-window stash (mirror of pc-ui-dom)
  index.js          backend barrel (re-exports universal widgets + h)
```

The WPT corpus harness in `../../scripts/wpt/` exercises paint.js +
yoga-bind.js end-to-end against the W3C css-backgrounds / css-flexbox
/ css-grid reference tests.
