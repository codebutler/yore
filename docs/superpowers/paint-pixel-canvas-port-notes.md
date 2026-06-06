# Paint + the windowed pixel-canvas controller — port notes (focused-turn brief)

**Status:** the cap foundation is SHIPPED — the **`CanvasController`** (the design
below) landed via the Canvas primitive's `canvasRef` (commit "CanvasController —
imperative paint surface"; verify-paint-canvas 7/7, escape ALL BLOCKED). REMAINING:
the Paint APP port itself (`legacy/apps/paint`, ~1600 LOC core + 289 collab) — fully
headless-verifiable (draw → screenshot, snapshot-undo, PNG save → read back). The
"design needed" questions below are RESOLVED + implemented; jump to "Then the Paint
app".

## The gap (why Paint can't be built on the Canvas primitive today)

The v2 windowed `Canvas` (verified in `primitives-impl.ts`):
- `applyCanvasDraw` runs the app's `draw(surface)` inside a Solid **effect** — the
  REACTIVE repaint model ("animation drives a signal the draw reads; there is no
  imperative redraw handle"). Paint draws **imperatively** on every `pointermove`,
  accumulating onto a persistent bitmap — the reactive full-repaint model is wrong
  for it.
- `controllerRef` yields a plain **`BoxHandle`** (measure/setStyle/…), NOT a
  canvas controller — so there is no pixel access, no persistent imperative
  surface, no `toDataURL`.
- `DrawSurface` (the frozen projection, no `.canvas`) already has the full 2D API
  incl. `getImageData`/`putImageData`/`createImageData`/`fillRect`/`fillStyle`, so
  v1's `pixel-draw.js` math (`stampLine`/`strokeRect`/`strokeEllipse`/`floodFill`/
  `pickColorAt`) ports cleanly — EXCEPT `floodFill`/`pickColorAt` read `ctx.canvas.
  width/height` (no `.canvas` on DrawSurface) and Paint needs `canvas.toDataURL`
  (a canvas method, not on the ctx surface) + `drawImage(htmlImage)` for load.

## Resolved design — a `CanvasController` via `controllerRef`

Extend the `Canvas` primitive so `controllerRef` yields a **`CanvasController`**
(extends `BoxHandle`) — an inert IMPERATIVE paint surface. **The SES win: the big
ImageData buffers NEVER cross to the compartment** — flood-fill / snapshots run
host-side on the controller; only numbers / colour strings / a data-URL string
cross. (This also resolves the shared-module-placement question: the pixel-draw
math lives host-side in the controller impl, NOT a `js/pixel-draw.ts` shared
module a compartment would have to import — there is no clean module-map seam for
app-shared pure logic, and keeping it host-side is both simpler and safer.)

```ts
// js/ui/types.ts — yielded by the Canvas primitive's controllerRef (kind:"canvas")
export interface CanvasController extends BoxHandle {
  size(): { w: number; h: number };
  resize(w: number, h: number): void;                 // clears undo (dims changed)
  // Imperative pixel-draw (v1 pixel-draw.js, host-side over the persistent ctx):
  stampLine(x0: number, y0: number, x1: number, y1: number, color: string, size: number): void;
  strokeRect(x0: number, y0: number, x1: number, y1: number, color: string, size: number): void;
  strokeEllipse(x0: number, y0: number, x1: number, y1: number, color: string, size: number): void;
  floodFill(x: number, y: number, color: string): void;     // reads/writes ImageData HOST-side
  pickColorAt(x: number, y: number): string;                // returns a hex string
  clear(color?: string): void;
  // Undo: snapshots are host-held; the compartment holds only opaque numeric ids
  // (no ImageData crosses). The controller caps the ring + releases on overflow.
  snapshot(): number;
  restore(id: number): void;
  releaseSnapshot(id: number): void;
  // Persistence / IO (inert string in/out — no host Image/Blob crosses):
  toDataURL(type?: string, quality?: number): string;       // PNG save → VFS
  drawImageURL(url: string, x: number, y: number, w?: number, h?: number): Promise<void>; // load (host decodes)
}
```

The persistent host `<canvas>` + 2D ctx live in the realizer (as today); the
controller closes over them. The reactive `draw` callback stays available for
canvas apps that want it (Clock) — Paint simply uses the controller imperatively
and ignores the reactive path. `controllerRef(makeController(el))` becomes
`controllerRef(makeCanvasController(el))` when `spec.kind === "canvas"` (a
canvas-typed controller that extends the BoxHandle one).

**SES checks (escape-e2e CRITICAL#19 / a paint probe):** the controller is frozen,
exposes no `.canvas`, snapshot ids are numbers, `toDataURL`/`pickColorAt` return
strings, `floodFill`/`stampLine` return void — no ImageData / Image / canvas
element crosses. A draw→snapshot→clear→restore→`pickColorAt` roundtrip + a
`toDataURL` non-empty assertion proves it works non-vacuously.

## Empirical validation needed first (cheap, do at impl start)

- Does the host `<canvas>` backing PERSIST between the reactive effect runs (so
  imperative strokes accumulate)? The effect just calls `draw(surface)` and the
  browser canvas isn't auto-cleared — so yes, but confirm Paint that ignores the
  reactive `draw` and only uses the controller paints persistently.
- `getImageData`/`putImageData` roundtrip fidelity through the projection (already
  used by visuals — should be exact).

## Then the Paint app (multi-step, after the cap)

Per the backlog: **port the core, defer collab.** v1 `legacy/apps/paint/index.js`:
- 8 tools (pencil/brush/eraser/line/rect/ellipse/fill/picker) + a 28-colour palette
  (`palette.js`) + brush sizes.
- Two-canvas base+preview (preview for in-progress shape drag) — in v2 the
  controller can host a preview layer or Paint composites on commit.
- 24-snapshot undo ring (`createHistory` + `historyKeydown`) → controller snapshot ids.
- Document-window chrome (it's a `document:` app — type "image", `/Documents/Paint/`)
  + VFS PNG save via `toDataURL` + open/load via `drawImageURL` (`vfs.readURL`).
- Canvas resize handles.
- DEFER: the Yjs/Trystero collab layer (`share.js`, needs `pc-os/collab` +
  `pc-os/identity` — identity now shipped; collab is `#35`).

## Verification (fully mine — no Eric needed)

Draw strokes via real `page.mouse` → screenshot vs v1; snapshot/undo restores
pixels; `toDataURL` → write to VFS → read back → non-empty PNG; flood-fill fills a
region; colour-picker returns the painted colour. All headless.
