# pc-ui-canvas backend — design spec

> **Status:** secondary spec, to be filed as a separate issue
> **Depends on:** the primary pc-ui v2 spec (`2026-05-31-pc-ui-v2-design.md`) shipping first
> **Estimate:** sequencing-dependent — should not start until the primary catalog is shipping and at least Phase 5 (Mail) of the rollout has landed

## Why

The v1 branch prototyped a universal renderer split into `pc-ui-dom` (DOM backend) and `pc-ui-canvas` (canvas backend). The 5 universal primitives (Box / Text / Image / Canvas / Stack) and 5 universal widgets (Label / Button / Icon / Tooltip / styled) work on either backend. The DOM backend ships in v1 (the primary spec); the canvas backend is this issue's deliverable.

Why canvas at all:
1. **Canvas-rendering apps.** Doom (WASM), Pinball, Mines, Tetris, the toy shells (Snake, Arkanoid, Chomp, Invaders, Walls, Turing), Paint's drawing surface, the Slide stage canvas, and Amp's audio viz all render to `<canvas>` today and would benefit from a uniform pc-ui surface around the canvas element itself.
2. **Native mobile / desktop shells.** A future Tauri or React-Native-style shell could host the canvas backend without a DOM. The same app code that runs in the browser runs in a canvas-only environment.
3. **GPU-accelerated experimental UIs.** Some future apps (a Figma-like, a notation editor, a real-time visualization tool) might want canvas-native rendering for the whole UI.

## Goals

1. **`pc-ui-canvas/` backend** that renders the same widget trees `pc-ui-dom` does — at least for the 10 universal widgets — to a single canvas surface.
2. **Backend selection** at boot: a flag on the SES sandbox-host picks DOM or canvas for a given app, or a hybrid (DOM chrome, canvas-rendered body for one widget).
3. **Canvas-rendering apps** (Doom, Pinball, Mines, Tetris, toys, Paint, Slide stage, Amp viz) ship on the canvas backend, validating the universal-primitive contract.
4. **Hybrid Canvas widget on DOM backend.** Apps on the DOM backend can drop a `<canvas>` (via the Canvas primitive) and draw to it imperatively — same escape hatch as today's Paint and Slide. This part is already in the primary spec.

## Non-goals

- Canvas-driven DOM widgets like Tabs, Sidebar, Toolbar, Statusbar. The universal contract covers primitives + 5 widgets; complex chrome widgets stay DOM-only.
- Cross-backend Webview support. Webview wraps `<iframe>`; canvas can't host an iframe. Canvas-backend apps that need foreign HTML use the DOM backend.
- Re-implementing the SES sandbox for canvas. Same sandbox-host; backend selection is a flag on the spawn call.

## Scope

### Canvas universal renderer

The pc-ui-canvas backend re-implements the Solid universal-renderer interface against a **Skia (CanvasKit-wasm)** surface. The same Skia API the DOM-backed `Canvas` primitive uses for `draw(skCanvas)` is also the canvas backend's internal paint surface — one rendering API, two backends.

- `createElement(kind)` → returns a virtual node (plain object). No real DOM.
- `setProperty(node, key, value)` → updates the virtual node's properties.
- `insertNode(parent, child, anchor)` → updates the virtual tree.
- A reconciler walks the virtual tree on every frame and paints it to the Skia canvas:
  - `Box` → `skCanvas.drawRect(rect, fillPaint)` + optional `drawRect(rect, strokePaint)` per the style.
  - `Text` → `skCanvas.drawText(str, x, y, paint, font)` with typeface from the shared font registry.
  - `Image` → `skCanvas.drawImage(skImage, x, y, paint)` (mask-image emulated via path clip + tint paint).
  - `Stack` → layout pass (Yoga; flexbox-equivalent), then paint children.
  - `Label`, `Button`, `Icon`, `Tooltip` — composed from primitives, layout + paint per the recipe.

The v1 branch's `js/lib/pc-ui-canvas/` carries a working scaffold (status: parked, exploratory): `skia.js` (CanvasKit init + font registry), `paint.js` (tree → Skia draw commands), `yoga-bind.js` (style props → Yoga layout), `css-parse.js` (lightningcss-backed style parsing), `hit-test.js`, `define-app.js`. v2 picks it up as the starting point.

### Backend selection

`sandbox-host.loadApp(id, { backend: "dom" | "canvas" })`. Default `"dom"`. Apps declare their preferred backend in their registry entry. Hybrid (canvas-bodied DOM window) is the same as today's `Canvas` primitive inside a DOM widget tree — no new mechanism.

### Canvas-rendering apps to port

Phase order (independent of primary spec's app rollout, but starts AFTER primary Phase 5):

1. **Toy shells first** (Snake, Arkanoid, Chomp, Invaders, Walls, Turing). Each is small + already canvas-driven via `js/lib/toy-shell.js`. Validates the canvas backend's universal-widget contract end-to-end.
2. **Mines, Tetris, Pinball.** More complex; validates input handling (keyboard for Tetris, mouse for Pinball) on canvas.
3. **Doom WASM.** Doom already drives its own canvas via the Emscripten output; the canvas backend wraps it as a single full-canvas Canvas primitive. Validates the WASM integration path.
4. **Paint surface.** Apps with a mixed DOM-chrome + canvas-body pattern. Paint's toolbox + palette stay DOM; the drawing surface stays canvas. Should mostly already work via the Canvas primitive on the DOM backend.
5. **Slide stage.** Same hybrid pattern as Paint.
6. **Amp viz.** Hybrid pattern: full-window canvas for the spectrum viz, DOM chrome around it.

## Architecture

```
js/lib/pc-ui-canvas/
├── renderer.js        # Solid universal renderer, virtual-tree out
├── reconciler.js      # virtual-tree → canvas paint pass
├── layout.js          # flexbox-equivalent layout pass
├── hit-test.js        # pointer-event hit-testing against virtual tree
├── widgets/
│   ├── box.js         # paint impl (Box already universal at the contract level)
│   ├── text.js        # paint impl
│   ├── image.js       # paint impl with mask emulation
│   ├── canvas.js      # escape hatch — paints a child canvas onto the parent
│   ├── stack.js       # layout + paint impl
│   ├── label.js       # composes text.js
│   ├── button.js      # composes box.js + text.js + hit-test
│   ├── icon.js        # composes image.js
│   └── tooltip.js     # composes box.js + text.js + hover state
└── index.js           # re-exports
```

The widget exports in `js/lib/pc-ui/` are the universal API; the per-backend `widgets/*.js` files contain the impls.

## Backend handshake

```js
// js/system/sandbox-host.js (primary spec)
async function loadApp(id, opts = { backend: "dom" }) {
  // ... SES Compartment setup ...
  const moduleMap = {
    "pc-ui": opts.backend === "canvas"
      ? "/js/lib/pc-ui-canvas/index.js"
      : "/js/lib/pc-ui-dom/index.js",
    // pc-os/* same regardless of backend
  };
  // ...
}
```

The app's import of `"pc-ui"` resolves to whichever backend was selected. The app code is unchanged — it imports the same `Button` either way.

## Tests

- Per-widget paint test: render a known widget tree to a canvas + read back pixels, diff against a reference image.
- Hit-test unit tests against the layout pass.
- Visual diff harness: same flow as DOM backend, plus a canvas-specific shoot script that renders the spec page on the canvas backend.

## Open questions

- **Text rendering fidelity.** Canvas `fillText` differs from DOM font rendering across OSes. May need a small font-metrics shim or settle for "close enough".
- **Pointer event mapping.** Browser pointer events fire on the canvas; we need to project x/y back through the layout pass to the right virtual node. Standard problem; standard solution.
- **Performance.** Repainting the full tree per frame is expensive for complex trees. Out of scope for v1 of this issue — get correctness first.
- **DOM-only widget fallback.** What happens when an app on the canvas backend imports `Tabs` or `Sidebar` (DOM-only)? Two options: error at module load (cleanest), or render a placeholder Box (more permissive). Probably error.

## What carries over from the v1 branch

The v1 branch has a `js/lib/pc-ui-canvas/` directory with stub impls and a few tests (`js/lib/pc-ui-canvas/{css-parse,svg-icon,skia}.test.js`). Those tests + the directory skeleton carry over. The canvas-renderer plumbing was prototyped; the widget paint impls were not. Treat the v1 canvas directory as the starting scaffold.
