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
3. One browser mount target: a full-viewport `<canvas>` painting the entire desktop. The renderer paints everything visible — Taskbar, Desktop, Windows, Dialogs, app bodies — onto that single surface.
4. Same `pc-os/*` services on both backends — module map unchanged.
5. Same `.tsx` source on both backends — sucrase's `jsxImportSource` resolves to the canvas runtime via the SES module map when the canvas backend is selected.
6. Visual parity with DOM backend — pixel diff via the existing `scripts/visual/` harness.

## Non-goals

- **Text input on canvas.** `Input`, `TextArea` render as red-background placeholders (see "Catalog on canvas"). The system boots in either DOM or canvas mode — users who need text input boot in DOM mode. No hidden input bridge, no IME composition, no caret model, no selection model — none of it. The single most expensive engineering category in canvas-UI projects, explicitly deferred.
- **Native shell** — React-Native-style runtime, platform IME, native menus, native window manager, `pc-os/*` native bindings. Separate spec.
- **`NativeSelect`, `FileInput`** — DOM-shaped form primitives that don't make sense on a pure Skia surface. Render as red placeholders on canvas.
- **DOM-only widgets** (`RichTextEditor`, `CodeEditor`, `Video`, `Webview`) — already DOM-only in the primary spec; render as red placeholders on canvas.
- **Accessibility tree mirroring** for canvas mode. Canvas is opaque to assistive technology. Spec 2 (native shell) revisits via platform AT APIs.
- **Mixed backends.** The system boots in one backend; every app runs in that backend. No per-app or per-window mix. (The `Canvas` widget escape hatch from the primary spec still works inside a DOM tree for Skia subtrees — that's not a backend mix, just one widget delegating to Skia.)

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

The renderer is **completely agnostic** to where the surface came from. Two concrete hosts:

- **Browser** — host creates a full-viewport `<canvas tabindex="0">`, attaches `pointer*` + wheel + `keydown` / `keyup` listeners on it, calls `MakeWebGLCanvasSurface`, hands the surface in. The rendered tree is the entire desktop (system chrome + windows + apps).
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

### Style handling

The primary spec defines how widgets author styles (style props on JSX, theme tokens, etc.); this section is what the canvas backend does with them.

**Ingestion.** Each virtual node carries a flat `styles` map (`{ background: "rgb(var(--c-fg))", padding: 8, borderRadius: 4, ... }`). Solid pushes style updates via `setProperty(node, "style", value)`; the renderer normalizes the value (expands shorthand like `padding: "4px 8px"`, resolves theme tokens via the registry described below) and partitions the resolved properties into three buckets:

- **Layout** → Yoga (width, height, padding, margin, flex, gap, position, top/left/right/bottom, etc.) — fed to `yogaNode.set*` methods via `yoga-bind.js`.
- **Paint** → per-node paint state (background, color, borderRadius, borderColor, borderWidth, boxShadow, opacity, transform, backdropFilter, mask, etc.) — consumed by `paint.js` during the paint pass.
- **Behavioral** → host state (cursor, pointerEvents) — consumed by hit-test + cursor sprite painter.

**Theme tokens.** `pc-os/theme` owns a host-side registry of token values (`--c-fg`, `--bg-window`, `--c-accent`, etc.). Style values containing `var(--name)` are resolved at parse time by substituting the registry value. Theme changes (light → dark, user theme override) update the registry and mark all nodes whose styles reference resolved tokens as dirty, triggering a repaint. The DOM cascade (per-element custom-property overrides) is **not** simulated; tokens are scoped to the system root only.

**CSS-string parsing.** `vendor/lightningcss` (carried from v1 via `css-parse.js`) parses CSS strings at runtime — used when an app authors a static stylesheet, when a theme is loaded from a CSS file, or when an import path resolves to a `.css`. Parsed rules become `{ selector → { property: value } }`; the renderer matches selectors against the virtual tree (tag + class + id only; no descendant selectors beyond direct child) and applies properties as if they'd been set via style props. For v2-native apps that only use style props on JSX, lightningcss isn't invoked.

**Supported CSS subset.**

Paint (Skia):
- Background: solid color, `linear-gradient`, `radial-gradient`
- Border: color, width, radius — per-side widths/colors supported
- Shadow: `box-shadow`, `text-shadow`
- Opacity, transform (translate/scale/rotate/matrix)
- Clipping: `overflow: hidden` + border-radius clipping for child paint
- `backdrop-filter: blur(N)` via Skia `ImageFilter.MakeBlur`
- Foreground color (text + icon mask)
- `cursor` (drives host-painted cursor sprite)

Layout (Yoga):
- Flexbox (full)
- Grid (mapped to nested Yoga; see "Layout — Yoga")
- Padding, margin, gap, position absolute/relative, top/left/right/bottom

Silently ignored:
- `@media` queries except `(prefers-color-scheme)` — that one flips the theme registry; viewport queries are no-ops
- Vendor-prefixed properties
- Print styles

Per-node interaction state (`isHovered`, `isFocused`, `isPressed`) drives `:hover` / `:focus-visible` / `:active` selectors when they appear in parsed CSS. The renderer evaluates these against per-node signals updated by hit-test + focus model + pointer state — there's no DOM cascade. For v2-native style-prop apps, the canonical pattern is Solid signals + conditional style values (works identically on both backends).

**Animations + transitions.** CSS `transition` and `@keyframes` are parsed by lightningcss but **not driven by the canvas backend**. Widgets that want animation use Solid effects + the scheduler's per-frame tick to interpolate values. The scheduler exposes `requestRepaint()` for animation frames; widgets call it from their effect.

**Unsupported (renders the affected node as a red placeholder + logged error):**
- `position: sticky`
- `filter` other than `blur`
- `mix-blend-mode` other than `multiply` / `screen` (used by icon masking)
- CSS Grid layouts that don't map cleanly to nested flex (rare; flagged at parse time)

The placeholder behavior here is identical to unsupported widgets — the rest of the tree keeps rendering, the affected node shows a red rect with a labeled reason.

### Layout — Yoga

Each virtual node carries a `YogaNode`. Style props translate to Yoga setters via `yoga-bind.js` (carried from v1; called from the style-handling partition step above). One `calculateLayout(width, height)` call per frame fills each node's `{ x, y, width, height }`. Yoga is flexbox-equivalent; the spec's `Grid` primitive maps to nested Yoga layouts with `flex-wrap` and explicit row / column children.

### Hit-testing

Pointer events arrive in surface coordinates. The hit-test walks the virtual tree from root in reverse z-order, finding the deepest node whose `node.layout` (extended by hit-padding for small click targets) contains the point. The hit node receives the projected event via its standard event prop (`onClick`, `onPointerDown`, etc.).

Z-order respects: window stacking (cluster-aware via `pc-os/window`), Popover / Menu / Tooltip overlay layers, and per-window child stacking.

### Input event model

**Pointer.** Browser host attaches `pointerdown` / `pointermove` / `pointerup` / `pointercancel` / `wheel` listeners on the `<canvas>` DOM element. Each event projects to surface coordinates, routes through hit-test, and is delivered to the widget's pointer prop. Same `ProjectedPointerEvent` shape as the DOM backend (no live DOM `target` ref).

**Keyboard (non-text only).** The `<canvas>` element carries `tabindex="0"` so it can be focused and receive keyboard events. The host attaches `keydown` / `keyup` listeners directly on the canvas and forwards events to the renderer. The renderer routes to either:

- the **focused virtual node** (`focusedNode` signal — set when a widget calls `focus()` via its controller), for widget-local keys: Space toggles Checkbox; ArrowLeft / ArrowRight step Range; Tab moves focus; Enter activates Button; Esc dismisses popovers; OR
- **global** `KeyboardShortcut` registrations from `pc-os/keyboard` (game keys, app-wide shortcuts).

**No composition / text editing.** The keyboard listeners are on a `<canvas>`, not an `<input>` — no `compositionstart` / `compositionupdate` / `compositionend` events to bridge. The system boots in DOM mode when text input is needed.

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

## Mount target

The canvas backend has **one mount target**: a single `<canvas>` covering the viewport, painted by the renderer. Everything visible — Taskbar, Desktop, Windows + their chrome (titlebar, resize, close), Dialogs, StartMenu, ToastHost, BootCurtain, app bodies, the lot — paints onto that one Skia surface.

This works because every system-chrome widget in the primary spec composes only primitives (Taskbar, Desktop, StartMenu, Window, Dialog, etc. are pc-ui-composed). The cluster algorithm operates on positions; backend-agnostic. The boot sequence's mount call hands the canvas surface to `createCanvasRenderer`.

What the mount target needs from the host:

- A `<canvas>` element sized to the viewport, with `MakeWebGLCanvasSurface` (or fallback `MakeCanvasSurface` for software rendering).
- Pointer / wheel listeners on the canvas element, forwarded to the renderer.
- `tabindex="0"` on the `<canvas>` element so it can be focused; `keydown` / `keyup` listeners attached directly to the canvas.
- A cursor sprite painted by the host based on hit-test results (no CSS `cursor: pointer` to lean on; the canvas backend's host paints the cursor based on the hit widget's `cursor` prop, using sprites carried from `css/cursors.css`).
- Window resize → re-create the surface at the new size + repaint.

**Not a mount target** — the `Canvas` widget escape hatch from the primary spec. That's a widget that lets a DOM-backend app paint Skia inside one of its widgets. It works regardless of which backend the system booted in, and it's in the primary spec's scope, not this one. Paint's drawing surface, Slide's stage, Amp's spectrum viz, and Slide present mode all use the Canvas widget — they don't need the canvas backend at all.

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
  Reboot the system in DOM mode (default, or ?backend=dom) if you
  need text input.
  ```
- Renders at the widget's allocated layout rect with `--c-warn` background and a small VT323 label inside: `"Input (unsupported on canvas)"`.
- Does **not** crash the app. The rest of the widget tree keeps rendering.

The same treatment applies to the 4 DOM-only widgets (`RichTextEditor`, `CodeEditor`, `Video`, `Webview`): they're exported as red-background placeholders so an accidentally-imported widget doesn't take down the desktop in canvas mode.

Style of the placeholder is consistent: `--c-warn` background at full opacity, label in white VT323 monospace, no border. Easy to spot visually during development.

### Universal widgets (49) — zero changes

The 49 universal widgets are *literally the same code* on both backends. They compose primitives via JSX and react to the same prop / context / event surfaces. The canvas backend's job ends at primitives; the widgets inherit.

Implication: the 4 composed widgets that statically import unsupported primitives (`TextField` → Input; `ColorPicker` → Input; `Autocomplete` → Input; `TokenField` → Autocomplete → Input) render their non-input chrome normally and show the red placeholder where their input would have been. That's *informative*: you see exactly which slot needs DOM backend.

## System chrome on canvas

`Window`, `Taskbar`, `Desktop`, `StartMenu`, `Dialog`, `BootCurtain`, `BrokenAppFrame`, `Bsod`, `NetworkDialUpModal`, `ToastHost` are all pc-ui-composed widgets per the primary spec. They paint via Skia automatically on canvas backend.

The window cluster algorithm (kept from v1 in `js/window-clusters.js`, carried to `v2-phase0`) operates on widget positions; backend-agnostic. The same code drives layout on both backends.

## Backend selection

**The backend is system-wide, all-or-nothing.** Selected at boot time; every app's SES compartment receives the same backend's module map. There is no per-app `backend` field on the manifest and no per-window override.

```
?backend=canvas      → boot the desktop into canvas backend
                       (every app's pc-ui resolves to pc-ui-canvas)
?backend=dom         → boot into DOM backend (default)
                       (every app's pc-ui resolves to pc-ui-dom)
```

The SES sandbox-host reads the boot flag once and uses the same module map for every compartment it spawns. Apps don't declare a backend preference; they just run on whichever the system booted with.

**What this means for apps that can't work on canvas.** An app that imports `Input` or `RichTextEditor` — anything in the "not shipped" set in "Catalog on canvas" — will render those widgets as red-background placeholders when the system is in canvas mode. The app keeps running; the unsupported slot is visible. Users who need text input boot the system in DOM mode.

**Apps that work in both modes** get a Skia-rendered version of their chrome on canvas backend and a DOM-rendered version on DOM backend, with zero per-app code changes. Games and visualizations are the primary apps that benefit from canvas mode.

**Mixed-rendering within a single app** is not a concern of this spec. A DOM-backend app that wants a Skia-rendered subtree already has the `Canvas` widget escape hatch from the primary spec — `Canvas({ draw: (skCanvas) => ... })` paints Skia inside a DOM tree. Paint's drawing surface, Slide's stage, Amp's spectrum viz, and Slide present mode all use this.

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
- Mount-target contract + browser host (full-viewport `<canvas tabindex="0">` + pointer + keyboard listeners).
- Hello-world: one `Button` rendered to canvas, click handler fires. No system chrome yet — the canvas surface mounts a single tree directly.

### Phase C1 — Visual primitives (2 sprints)

- Box, Text, Image, Canvas, VStack / HStack / Grid paint impls.
- Composed widgets (Label, Button, Icon, Tooltip) validate for free.
- The spec page renders to canvas (one widget tree, no Window chrome) — visual diff vs DOM reference establishes the per-pixel tolerance budget.

### Phase C2 — Non-text form primitives (2 sprints)

- Checkbox, Radio, Range paint impls.
- Slider, Select (uses Menu, no text), DatePicker, TimePicker, FormField compose for free.
- Keyboard navigation: Tab cycles focus; Space toggles Checkbox/Radio; Arrow steps Range; Enter activates Button; Esc dismisses popovers.

### Phase C3 — Placeholder rendering (1 sprint)

- Red-background placeholders for Input, TextArea, NativeSelect, FileInput, RichTextEditor, CodeEditor, Video, Webview.
- Console error logging (once per type per app session).
- Visual-regression test confirms placeholders paint correctly.

### Phase C4 — System chrome + boot integration (2-3 sprints)

- Window widget paint impl + cluster behavior wiring.
- Taskbar, Desktop, StartMenu, Dialog (without inputs), BootCurtain, ToastHost paint.
- Boot sequence wiring: `?backend=canvas` boots the system into canvas mode; `js/system/boot.ts` mounts the full-viewport `<canvas>`, creates the renderer, hands it to the system mount.
- Mouse-cursor sprite painting (no CSS `cursor` on canvas; host paints sprite based on hit-test result).
- Demo: boot the desktop into canvas mode, launch a few non-text apps (Clock, Calc, Glyphs).

### Phase C5 — App ports + long tail (open-ended)

- Doom WASM port (uses Canvas widget at full window; validates WASM integration via the Canvas widget escape hatch).
- Games: Tetris, Mines, Pinball, Hearts, Solitaire, Reversi, Cards.
- Wallpapers: Conway, Pipes, Flying Toasters, Mandelbrot, Sonar.
- Toy shells: Snake, Arkanoid, Chomp, Invaders, Walls, Turing.
- Visualizations: Amp viz, Slide present mode.
- Visual-regression coverage for every supported widget.
- Performance pass if needed (see open questions).

## Open questions

- **Text rendering fidelity.** CanvasKit uses its own font stack; OS-native rendering differs. Even plain Latin English will diff 1–2 pixels per glyph between backends. Visual-regression tests need a tolerance budget. Apps depending on text metrics (column widths, ellipsis truncation) may misalign. Pin tolerance during C1 against the spec page; revisit per-app during C5.
- **Repaint strategy.** Full-tree repaint per frame is simple but expensive at desktop scale (5 windows + taskbar + icons = 1000+ widgets considered). Phase C0 ships simple. If performance bites during C4 (the whole-desktop paint is where it would), introduce dirty-rect tracking or layer caching as a focused follow-up.
- **Focus model.** Without text input, focus is just "which widget is keyboard-active" — Tab cycles in tree order, Shift+Tab reverses. Pin tree-order rules + focus-ring paint during C2. System-wide focus is owned by the `<canvas tabindex="0">` element while the browser tab has it; per-widget focus lives in the renderer's `focusedNode` signal.
- **Mouse-cursor sprite.** No CSS `cursor: pointer` to lean on. Hit-test resolves which widget the pointer is over; the host paints a cursor sprite based on the widget's `cursor` prop. Cursor sprites carried from `css/cursors.css` (re-rendered as Skia paths). Pin during C4.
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
└── index.js             # backend barrel                          (85 LOC)

vendor/canvaskit/        # CanvasKit-wasm bundle, fonts, loader    (~7MB)
```

Plus the unit tests: `skia.test.js` (103 LOC), `css-parse.test.js` (198 LOC), `svg-icon.test.js` (188 LOC).

**Not on `v2-phase0` yet — written in Phase C0:**

- `renderer.js` — Solid universal renderer wiring (`createElement` / `setProperty` / `insertNode` / `removeNode` / `setText` element ops). Phase C0's main deliverable.
- `jsx-runtime.js` — Solid automatic JSX runtime endpoint that resolves through the canvas renderer.

**Primary spec dependencies (not in this spec's scope; must exist before Phase C0 can ship):**

- `js/lib/pc-ui/` widget implementations for Box, Text, Image, Canvas, Stack family, Checkbox, Radio, Range — currently only `jsx-runtime.js` + `styled.js` exist on `v2-phase0`.
- `js/lib/pc-os/` service modules — `pc-os/canvas` (font/image loading), `pc-os/theme` (token registry), `pc-os/keyboard` (global shortcuts), `pc-os/window` (cluster z-order). The directory doesn't exist on `v2-phase0` yet.
- SES sandbox-host with per-app module-map resolution for `pc-ui` and `pc-ui/jsx-runtime`.
- Primary spec Phase 5 (Mail) shipped — the canvas spec's catalog is keyed off the primitives + universal widget set that primary spec defines, which the spec assumes stabilizes by Phase 5.

Phase C0 picks these up, fills in the gaps (form primitive paint impls, placeholder widgets, JSX runtime endpoint, full-viewport mount target, boot integration), and validates against the primary spec's catalog via the visual-regression harness.
