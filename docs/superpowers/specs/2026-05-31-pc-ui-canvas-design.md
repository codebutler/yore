# pc-ui-canvas backend — design spec

> **Status:** secondary spec; depends on the primary v2 spec shipping first
> **Excludes:** text input on canvas, IME, accessibility tree mirroring, native shell — separate spec
> **Estimate:** start AFTER primary Phase 5 (Mail) ships and the catalog stabilizes

## Vision

pc-ui renders the same widget catalog to either a real DOM tree (DOM backend, primary spec) or a Skia surface (canvas backend, this spec) via CanvasKit-wasm. The renderer is mount-target-agnostic: hand it any `SkSurface` plus event ports for pointer and keyboard input, get a rendered widget tree out. Browser today via `<canvas>` + CanvasKit; a React-Native-style native shell (separate spec) plugs in later with a platform-native `SkSurface`.

**The architecture's key property: only primitives differ between backends.** The 49 universal widgets are *literally the same code* on either backend — they compose primitives and inherit per-backend behavior automatically. The canvas backend's job is to provide canvas-equivalent paint impls for the primitives that ship on canvas, and to refuse-with-clear-feedback the ones that don't.

## Why now

1. **Canvas-rendering apps unblock.** Doom (WASM), Pinball, Mines, Tetris, the toy shells, Paint's drawing surface, Slide's stage, Amp's spectrum viz — all currently render via the `Canvas` widget escape hatch on DOM backend. A real canvas backend lets the whole app run as Skia, including its toolbar / palette / status chrome.
2. **Whole-app canvas mode** unlocks the path to a native shell. Without ever shipping native, having the architecture support a Skia-only mount target keeps the universal-widget abstraction honest.
3. **The renderer scaffold is already on `v2-phase0`** (carried from v1). The spec captures the contract that's been quietly true since v1 prototyped it.

## Goals

1. `pc-ui-canvas/` provides Skia paint impls for the primitives in scope (see "Catalog on canvas").
2. The 49 universal widgets work unchanged on canvas (they compose primitives).
3. Two browser mount targets: **body-only** (canvas inside a cb-window) and **whole-app** (full-viewport canvas painting the entire desktop).
4. Same `pc-os/*` services on both backends — module map unchanged.
5. Same `.tsx` source on both backends — sucrase's `jsxImportSource` resolves to the canvas runtime via the SES module map when the canvas backend is selected.
6. Visual parity with DOM backend — pixel diff via the existing `scripts/visual/` harness.

## Non-goals

- **Text input on canvas.** `Input`, `TextArea` render as red-background placeholders (see "Catalog on canvas"); apps that genuinely need text input declare `backend: "dom"` in their manifest. No hidden input bridge, no IME composition, no caret model, no selection model — none of it. The single most expensive engineering category in canvas-UI projects, explicitly deferred.
- **Native shell** — React-Native-style runtime, platform IME, native menus, native window manager, `pc-os/*` native bindings. Separate spec.
- **`NativeSelect`, `FileInput`** — DOM-shaped form primitives that don't make sense on a pure Skia surface. Render as red placeholders on canvas.
- **DOM-only widgets** (`RichTextEditor`, `CodeEditor`, `Video`, `Webview`) — already DOM-only in the primary spec; render as red placeholders on canvas.
- **Accessibility tree mirroring** for whole-app canvas mode. Canvas is opaque to assistive technology. Spec 2 (native shell) revisits via platform AT APIs.
- **Hybrid widget trees** within a single window — a window is either DOM-rendered or canvas-rendered, not both. Cross-window hybrid (one DOM window + one canvas window on the same desktop) is supported through the existing cluster z-coordination.

## Architecture

### Mount-target contract

The canvas backend exposes one entry point:

```ts
import { createCanvasRenderer } from "pc-ui-canvas";

const renderer = createCanvasRenderer({
  surface: SkSurface,                          // CanvasKit-managed surface
  size: { width: number; height: number },     // logical pixels
  devicePixelRatio: number,

  // Event ports — the host shell forwards input from wherever it
  // lives (canvas DOM element listeners in browser, platform input
  // events in native shell). The renderer routes through hit-testing
  // to the right virtual node.
  onPointerEvent: (e: ProjectedPointerEvent) => void,
  onKeyEvent: (e: ProjectedKeyboardEvent) => void,
  onResize: (size: { width: number; height: number }) => void,
});

renderer.mount(widgetTree);                    // returns dispose() fn
```

The renderer is **completely agnostic** to where the surface came from. Three concrete hosts:

- **Browser body-only** — host creates a `<canvas>` inside a cb-window's body, attaches `pointer*` listeners on it, attaches a hidden `<div tabindex="0">` next to the canvas for keyboard delivery, calls `MakeWebGLCanvasSurface`, hands the surface in.
- **Browser whole-app** — host creates a full-viewport `<canvas>`, same event wiring, but the rendered tree includes system chrome (Taskbar/Desktop/Windows) rather than one app's body.
- **Native shell** — host (spec 2) provides a platform `SkSurface` and forwards platform input events. The renderer code doesn't change.

### Solid universal renderer

Uses `solid-js/universal`'s `createRenderer` with custom element ops:

```ts
const renderer = createRenderer({
  createElement(kind: string): VirtualNode {
    // allocate node, init YogaNode
  },
  setProperty(node: VirtualNode, key: string, value: unknown) {
    // update + mark dirty
  },
  insertNode(parent: VirtualNode, node: VirtualNode, anchor?: VirtualNode) {
    // insert + Yoga reparent
  },
  removeNode(parent: VirtualNode, node: VirtualNode) {
    // remove + Yoga detach
  },
  setText(node: VirtualNode, value: string) {
    // text-node update
  },
});
```

Solid's reconciler runs in the app compartment as usual. The element ops mutate the host-side virtual tree. Per frame the scheduler runs layout → paint → present.

### Layout — Yoga

Each virtual node carries a `YogaNode`. Style props translate to Yoga setters via `yoga-bind.js` (carried from v1). One `calculateLayout(width, height)` call per frame fills each node's `{ x, y, width, height }`. Yoga is flexbox-equivalent; the spec's `Grid` primitive maps to nested Yoga layouts with `flex-wrap` and explicit row / column children.

### Hit-testing

Pointer events arrive in surface coordinates. The hit-test walks the virtual tree from root in reverse z-order, finding the deepest node whose `node.layout` (extended by hit-padding for small click targets) contains the point. The hit node receives the projected event via its standard event prop (`onClick`, `onPointerDown`, etc.).

Z-order respects: window stacking (cluster-aware via `pc-os/window`), Popover / Menu / Tooltip overlay layers, and per-window child stacking.

### Input event model

**Pointer.** Browser host attaches `pointerdown` / `pointermove` / `pointerup` / `pointercancel` / `wheel` listeners on the `<canvas>` DOM element. Each event projects to surface coordinates, routes through hit-test, and is delivered to the widget's pointer prop. Same `ProjectedPointerEvent` shape as the DOM backend (no live DOM `target` ref).

**Keyboard (non-text only).** Browser host maintains a hidden `<div tabindex="0">` adjacent to the canvas. While the canvas surface has focus, that div is the active element. The host attaches `keydown` / `keyup` listeners on it and forwards events to the renderer. The renderer routes to either:

- the **focused virtual node** (`focusedNode` signal — set when a widget calls `focus()` via its controller), for widget-local keys: Space toggles Checkbox; ArrowLeft / ArrowRight step Range; Tab moves focus; Enter activates Button; Esc dismisses popovers; OR
- **global** `KeyboardShortcut` registrations from `pc-os/keyboard` (game keys, app-wide shortcuts).

**No composition / text editing.** The hidden focus catcher is a `<div>`, not an `<input>`. No IME composition events are bridged. Apps that need text input declare `backend: "dom"`.

### Font registry

CanvasKit typefaces, module-level `Map<family, Typeface>`. The shared `pc-os/canvas.loadFont(family, url)` writes here. Layout's text-measurement (Yoga `measure` functions on text leaves) and paint both read from the same registry.

### Image + SVG decoding

CanvasKit `MakeImageFromEncoded` for raster bitmaps; `MakeSVGFromString` for SVG. Both flow through `pc-os/canvas.makeImage(blob)` and `pc-os/canvas.parseSvg(str)` — same façade on both backends.

### JSX runtime endpoint

`pc-ui-canvas/jsx-runtime.js` wires Solid's automatic JSX runtime against the canvas renderer's element ops. The SES module map per-app, when the canvas backend is selected:

```js
moduleMap: {
  "pc-ui":             "/js/lib/pc-ui-canvas/index.js",
  "pc-ui/jsx-runtime": "/js/lib/pc-ui-canvas/jsx-runtime.js",
  "pc-os/*":           "/js/lib/pc-os/<service>.js",     // unchanged
}
```

Sucrase emits `import { jsx } from "pc-ui/jsx-runtime"`; the map resolves to the canvas runtime. App `.tsx` source is unchanged.

## Mount targets

### Body-only (DOM chrome + canvas body)

`<canvas>` inside a cb-window's body. DOM cb-window owns chrome (titlebar, resize, close); canvas backend renders the app's widget tree into the body. Today's Paint surface + Slide stage + Amp viz already use this pattern via the `Canvas` widget on DOM backend.

What the canvas backend extends: instead of the app drawing imperatively into a `Canvas` widget, the **whole app body** is canvas-rendered — toolbars, sidebars, statusbars, the lot. This validates that composed widgets work when the renderer is canvas.

### Whole-app

Single `<canvas>` covers the viewport. Renderer paints the entire desktop: Taskbar, Desktop, Windows, Dialogs, StartMenu, ToastHost, BootCurtain — all in Skia. No DOM cb-window anywhere.

Whole-app mode requires:

- System chrome widgets compose only primitives (already the case in primary spec — Taskbar, Desktop, StartMenu, etc. are pc-ui widgets composing Box / Text / Button / ListView / etc.).
- The boot sequence renders into the canvas surface (the system's `mount` call passes the surface to `createCanvasRenderer`).
- The boot curtain (`BootCurtain` widget) paints via Skia.
- Mouse cursor is painted explicitly (no CSS `cursor: pointer` to lean on; the canvas backend's host paints the cursor sprite based on hit-test results — see open questions).

Use cases:

- Demo / proof that the abstraction holds at the desktop level.
- Slide present mode (full-screen, single canvas).
- The path to native shell — same `createCanvasRenderer` call, native surface.

## Catalog on canvas

### Primitives shipped on canvas (10)

| Primitive | Canvas paint impl |
|---|---|
| `Box` | `skCanvas.drawRect(rect, fillPaint)` + optional stroke. Border radius via `RRect`. Shadows via `drawShadow`. Backdrop blur via `ImageFilter.MakeBlur`. |
| `Text` | `skCanvas.drawText(str, x, y, paint, font)` for single-line. Multi-line: pre-shape via CanvasKit's `ParagraphBuilder`, paint each glyph run. **Selection painting is not implemented** — no text input on canvas. |
| `Image` | `skCanvas.drawImage(skImage, srcRect, dstRect, paint)`. `object-fit` handled via dstRect math. `mask-image`: paint colored fill, then `drawImage` with `BlendMode.DstIn`. |
| `Canvas` | Trivial — apps' `draw(skCanvas)` callback receives the renderer's own SkCanvas (translated / clipped to the widget's layout rect). |
| `VStack`, `HStack`, `Grid` | No paint; Yoga layout pass arranges children. |
| `Checkbox` | Square box at `size`; checkmark Skia path when `checked`. `switch` variant: rounded pill + moving thumb. Click (pointer down on hit-rect) toggles via `onChange`. Space toggles when focused. |
| `Radio` | Circle with smaller solid dot when checked. Group via shared `name` — host tracks per-name singletons. Click + Space same as Checkbox. |
| `Range` | Horizontal track + thumb circle. Drag thumb to update; click track jumps thumb. Arrow keys step by `step`; PageUp / PageDown step by 10×. Optional tick marks. |

### Primitives NOT shipped on canvas (4)

`Input`, `TextArea`, `NativeSelect`, `FileInput` are **exported by `pc-ui-canvas/index.js` as red-background placeholder widgets** rather than omitted. Each placeholder:

- Logs a console error on first mount (per widget type, per app session):
  ```
  [pc-ui-canvas] <Input> is not supported on the canvas backend.
  See spec section "Catalog on canvas" for the supported set.
  Apps that need <Input> should declare backend: "dom" in their manifest.
  ```
- Renders at the widget's allocated layout rect with `--c-warn` background and a small VT323 label inside: `"Input (unsupported on canvas)"`.
- Does **not** crash the app. The rest of the widget tree keeps rendering.

The same treatment applies to the 4 DOM-only widgets (`RichTextEditor`, `CodeEditor`, `Video`, `Webview`): they're exported as red-background placeholders so an accidentally-imported widget doesn't take down the whole desktop in whole-app canvas mode.

Style of the placeholder is consistent: `--c-warn` background at full opacity, label in white VT323 monospace, no border. Easy to spot visually during development.

### Universal widgets (49) — zero changes

The 49 universal widgets are *literally the same code* on both backends. They compose primitives via JSX and react to the same prop / context / event surfaces. The canvas backend's job ends at primitives; the widgets inherit.

Implication: the 4 composed widgets that statically import unsupported primitives (`TextField` → Input; `ColorPicker` → Input; `Autocomplete` → Input; `TokenField` → Autocomplete → Input) render their non-input chrome normally and show the red placeholder where their input would have been. That's *informative*: you see exactly which slot needs DOM backend.

## System chrome on canvas

`Window`, `Taskbar`, `Desktop`, `StartMenu`, `Dialog`, `BootCurtain`, `BrokenAppFrame`, `Bsod`, `NetworkDialUpModal`, `ToastHost` are all pc-ui-composed widgets per the primary spec. They paint via Skia automatically on canvas backend.

The window cluster algorithm (kept from v1 in `js/window-clusters.js`, carried to `v2-phase0`) operates on widget positions; backend-agnostic. The same code drives layout on both backends.

## Backend selection

Per-app via manifest:

```ts
type AppManifest = {
  // ... primary spec fields
  backend?: "dom" | "canvas";        // default "dom"
};
```

The backend is **per-app, not per-window**. An app's SES compartment receives one set of widget impls — either DOM or canvas — for all its windows. Apps that need both rendering modes today already have the escape hatch in the primary spec: a DOM-backend app can drop a `Canvas` widget (via `Canvas({ draw: (skCanvas) => ... })`) for the body of one window while the rest of the app stays DOM. That covers Paint's drawing surface, Slide's stage, Amp's spectrum viz, and Slide present mode without needing a per-window backend selector.

System whole-app mode (the entire desktop painted by one canvas surface) is selected at boot via a query param: `?backend=canvas` → boot sequence mounts the system chrome and apps into a full-viewport canvas surface. Body-only mode is the default for canvas-backend apps when the system is on DOM backend — each canvas-backend app gets its own `<canvas>` inside its cb-window's body.

The SES sandbox-host per-app resolves the `pc-ui` and `pc-ui/jsx-runtime` modules to the appropriate backend.

## Tests

- **Per-primitive paint diff.** Render a known widget composing the primitive to canvas → read pixels via CanvasKit's `readPixels` → compare against DOM-backend reference screenshot. Tolerance for font-rendering differences (CanvasKit fonts differ from OS-native fonts; see open questions).
- **Per-widget visual diff.** Same `scripts/visual/` harness, run with a `--backend=canvas` flag. Each window's screenshot diffed against DOM reference at acceptable tolerance.
- **Hit-test units.** Pure unit tests on layout + hit-rect math via `bun test`. No CanvasKit dependency.
- **Keyboard navigation flow.** Simulate Tab / Space / Enter / Arrow / Esc against a known focusable tree; verify focused-node signal updates and event delivery.
- **Placeholder rendering.** Mount each unsupported primitive on canvas; verify red background paints and console error logs exactly once per type.

## Rollout

Independent of the primary spec's app-driven rollout. Starts AFTER primary Phase 5 (Mail) ships so the catalog is stable.

### Phase C0 — Renderer foundation (1-2 sprints)

- Wire Solid universal renderer against Skia (extend v1's `pc-ui-canvas/renderer.js` already on `v2-phase0`).
- Yoga layout pass + style-prop binding (extend `yoga-bind.js`).
- Hit-testing (extend `hit-test.js`).
- Scheduler (rAF + dirty tracking; extend `scheduler.js`).
- Mount-target contract + browser body-only host.
- Hello-world: one `Button` rendered to canvas, click handler fires.

### Phase C1 — Visual primitives + first canvas-bodied app (2 sprints)

- Box, Text, Image, Canvas, VStack / HStack / Grid paint impls.
- Composed widgets (Label, Button, Icon, Tooltip) validate for free.
- First port: a wallpaper (Conway) or a simple toy game (Snake) using body-only mount.

### Phase C2 — Non-text form primitives + game ports (2 sprints)

- Checkbox, Radio, Range paint impls.
- Slider, Select (uses Menu, no text), DatePicker, TimePicker compose for free.
- Tetris, Mines, Pinball port.

### Phase C3 — Placeholder rendering + Doom port (1 sprint)

- Red-background placeholders for Input, TextArea, NativeSelect, FileInput, RichTextEditor, CodeEditor, Video, Webview.
- Console error logging (once per type per app session).
- Doom WASM ports (uses Canvas widget at full window; validates WASM integration).

### Phase C4 — System chrome + whole-app mode (2-3 sprints)

- Window widget paint impl + cluster behavior wiring.
- Taskbar, Desktop, StartMenu, Dialog (without inputs), BootCurtain, ToastHost paint.
- Boot sequence wiring for whole-app mount target.
- Mouse-cursor sprite painting (no CSS `cursor` on canvas).
- Whole-app demo: boot the desktop into canvas mode, launch a few games.

### Phase C5 — Long tail (open-ended)

- Remaining toy shells, Paint surface, Slide stage, Amp viz running canvas-bodied.
- Visual-regression coverage for every supported widget.
- Performance pass if needed (see open questions).

## Open questions

- **Text rendering fidelity.** CanvasKit uses its own font stack; OS-native rendering differs. Even plain Latin English will diff 1–2 pixels per glyph between backends. Visual-regression tests need a tolerance budget. Apps depending on text metrics (column widths, ellipsis truncation) may misalign. Pin tolerance during C1 against the spec page; revisit per-app during C5.
- **Repaint strategy.** Full-tree repaint per frame is simple but expensive at desktop scale (5 windows + taskbar + icons = 1000+ widgets considered). Phase C0 ships simple. If performance bites during C4 (whole-app mode is where it would), introduce dirty-rect tracking or layer caching as a focused follow-up.
- **Focus model.** Without text input, focus is just "which widget is keyboard-active" — Tab cycles in tree order, Shift+Tab reverses. Pin tree-order rules + focus-ring paint during C2. Whole-app mode: focus capture via the hidden `<div tabindex="0">`; releasing focus (e.g. user Tabs out of canvas in body-only mode) lets the surrounding DOM resume.
- **Mouse-cursor sprite in whole-app mode.** No CSS `cursor: pointer` to lean on. Hit-test resolves which widget the pointer is over; the host paints a cursor sprite based on the widget's `cursor` prop. Cursor sprites carried from `css/cursors.css` (re-rendered as Skia paths). Pin during C4.
- **`Dialog` without text inputs.** The primary spec's `customDialog` body can be any widget tree; if the tree contains `Input`, it'll show as red on canvas. Dialogs whose only sin is a single inert text field still render mostly-correctly. Confirmation dialogs, About boxes, etc. work fully.

## What carries over

The v1 `pc-ui-canvas/` scaffold is already on `v2-phase0`:

```
js/lib/pc-ui-canvas/
├── skia.js              # CanvasKit init + font registry          (338 LOC)
├── paint.js             # tree → Skia draw commands              (2,433 LOC)
├── yoga-bind.js         # style props → Yoga setters              (720 LOC)
├── css-parse.js         # lightningcss-backed style parser        (514 LOC)
├── hit-test.js          # point-in-rect against layout            (26 LOC)
├── define-app.js        # pc-shell integration                    (283 LOC)
├── svg-icon.js          # SVG path parser                         (100 LOC)
├── icon-cache.js        # SVG icon load + paths                   (55 LOC)
├── image-cache.js       # raster image load                       (61 LOC)
├── layout.js            # single-pass yoga.calculateLayout entry  (20 LOC)
├── scheduler.js         # rAF-coalesced repaint queue             (37 LOC)
├── renderer.js          # createRenderer wiring                   (126 LOC)
└── index.js             # backend barrel                          (85 LOC)

vendor/canvaskit/        # CanvasKit-wasm bundle, fonts, loader    (~7MB)
```

Plus the unit tests: `skia.test.js`, `css-parse.test.js`, `svg-icon.test.js`.

Phase C0 picks these up, fills in the gaps (form primitive paint impls, placeholder widgets, JSX runtime endpoint, whole-app mount target), and validates against the primary spec's catalog via the visual-regression harness.
