# Burst — vector + bitmap graphics studio

**Issue:** #2711

> Working name: **Burst**. A web-graphics design app for `pc`, inspired by
> Macromedia Fireworks (MX-era): a single-page canvas where **vector objects
> and bitmaps live side by side**, everything is **pixel-snapped** for crisp
> screen output, and the native source format is a lossless document you can
> re-edit forever (Fireworks' "PNG-as-source" idea — here it's our own VFS
> record). Not Illustrator (no print/CMYK, no infinite artboard), not Paint
> (not raster-only). The sweet spot Fireworks owned: **icons, buttons, mockups,
> sprites, and web graphics** built from editable vectors but tuned to the pixel
> grid.

---

## 1. Why this app, and what makes it "Fireworks"

The defining Fireworks traits we keep:

1. **Object model, not a pixel buffer.** The document is a list of _objects_
   (rectangles, ellipses, paths, text, bitmaps, groups). Objects stay editable
   — move a rectangle's corner radius weeks later, retype text, recolor a fill.
   Paint already owns the raster-buffer niche; Burst owns the object niche.
2. **Pixel-accurate vectors.** Coordinates snap to the integer pixel grid by
   default (toggleable). A 1px stroke renders as a crisp 1px line, not a fuzzy
   2px blur. This is _the_ Fireworks differentiator vs. Illustrator and is a
   natural fit for our chunky-pixel desktop aesthetic.
3. **Live, non-destructive effects.** Drop shadow, glow, bevel, blur, color
   adjust — applied as a _stack_ on an object, re-orderable and removable,
   never baked into pixels. (Fireworks "Live Filters" / the Effects panel.)
4. **Fills, strokes, styles.** Solid / linear-gradient / radial-gradient fills;
   stroke with width + alignment; reusable named **Styles** (a saved bundle of
   fill+stroke+effects) applied with one click.
5. **Layers + the object panel.** A right-rail showing the z-ordered object
   tree per layer, with show/hide/lock — the Fireworks "Layers" panel.
6. **Web-graphics export.** Export the whole canvas, a selection, or a named
   **slice** to PNG (and SVG for the vector-native path). Fireworks was a slice
   tool at heart; we do a lightweight version.

What we explicitly **drop** for v1 (Fireworks had 10 years of features): slices
as a full HTML-table export, symbol libraries, frames/animation, hotspots/image
maps, the bitmap-editing sub-mode (marquee/lasso on a pixel selection),
multi-page documents, master pages. These are noted as future work in §10.

---

## 2. Placement in the `pc` app model

- **Kind:** windowed `app`, `category: "studio"` (next to Paint, Page, Sheet).
- **Runtime:** a **document window** (`document:` manifest on `mountWindow`),
  `instanceKey: <inode>` so each file gets one cached window and survives
  rename. Same lifecycle family as Paint/Page/Sheet.
- **App id / scheme:** `burst` (implicitly claims the `burst:` URL scheme via
  `sdk/system/urls.ts`; used later for collab invites — see §9).
- **Directory:** `apps/burst/` with `manifest.js`, `index.js`,
  `template.html`, `style.css`, plus internal modules (§6). Per the SDK rules:
  no cross-app imports, shadow-DOM isolation, `importCss(import.meta.url, …)`,
  query through the shadow `root`, retitle via `win.setTitle`, tooltips via
  `tooltip()`, all chrome from `yore-*` components and `px-*` glyphs.

### Manifest (`apps/burst/manifest.ts`)

```javascript
export const manifest = {
  label: "Burst",
  kind: "app",
  category: "studio",
  icon: "px-burst", // new glyph in img/icons/yore/ (§8)
  fileIcon: "px-burst-doc",
  description: "Vector + bitmap graphics studio.",
  keywords: ["draw", "vector", "fireworks", "icon", "svg", "design"],
  opens: ["burst"], // native document type
  creates: [
    {
      label: "Drawing",
      type: "burst",
      defaultName: "New Drawing",
      defaultRecord: { type: "burst", creator: "burst", body: "" },
    },
  ],
  module: () => import("./index.js"),
};
```

The native record type is **`burst`** (not `image`) so Paint and Burst never
fight over the same files. We additionally register an **"Open With ▸ Burst"**
secondary on `image`/`svg` records (import path, §7).

---

## 3. Document model (the scene graph)

The whole document is a plain JSON object stored in the VFS record's `body`.
Keeping it pure JSON (not an SVG string) means undo snapshots, collab diffs,
and version history all work on a structured value, and we render it ourselves
to whichever target (screen SVG, PNG export, SVG export).

```typescript
type BurstDoc = {
  version: 1;
  width: number; // canvas size in px
  height: number;
  bg: string | null; // canvas background ("transparent" = null)
  layers: Layer[]; // bottom-to-top
  styles: Style[]; // named reusable fill+stroke+effect bundles
  nextId: number; // monotonic object id source
};

type Layer = {
  id: number;
  name: string;
  visible: boolean;
  locked: boolean;
  objects: ObjNode[]; // bottom-to-top within the layer
};

type ObjNode = Shape | TextObj | BitmapObj | GroupObj;

type Base = {
  id: number;
  name: string;
  x: number;
  y: number; // top-left of the object's local box
  w: number;
  h: number;
  rotation: number; // degrees, about the box center
  opacity: number; // 0..1
  fill: Fill | null;
  stroke: Stroke | null;
  effects: Effect[]; // live filter stack (§4)
  styleRef?: string; // name of an applied Style, if any
};

type Shape =
  | (Base & { kind: "rect"; rx: number }) // rounded-rect radius
  | (Base & { kind: "ellipse" })
  | (Base & { kind: "line"; x2: number; y2: number })
  | (Base & { kind: "path"; d: PathSeg[]; closed: boolean }); // pen tool

type TextObj = Base & {
  kind: "text";
  text: string;
  font: string; // family token
  size: number;
  weight: number;
  align: "left" | "center" | "right";
  lineHeight: number;
};

type BitmapObj = Base & {
  kind: "bitmap";
  src: string; // data: URL (embedded PNG/JPEG), self-contained
};

type GroupObj = Base & { kind: "group"; children: ObjNode[] };

type Fill =
  | { type: "solid"; color: string }
  | { type: "linear"; stops: Stop[]; angle: number }
  | { type: "radial"; stops: Stop[] };

type Stroke = {
  color: string;
  width: number;
  align: "center" | "inside" | "outside";
  cap: "butt" | "round" | "square";
  join: "miter" | "round" | "bevel";
  dash: number[] | null;
};

type Style = { name: string; fill: Fill | null; stroke: Stroke | null; effects: Effect[] };
```

**Pixel-snapping** is a render-and-edit concern, not a storage one: coordinates
are stored as numbers, but the edit handles round to integers while
`snap` is on (default), and a half-pixel offset is applied at render time for
odd stroke widths so a 1px line lands on a pixel boundary (the Fireworks crisp
look). Snap toggles per-document in the toolbar.

---

## 4. Rendering & live effects

**Render target: SVG in the shadow root.** We build an `<svg>` DOM tree from the
scene graph. SVG gives us, for free: vector crispness, gradients, text, the
`shape-rendering="crispEdges"` / `geometricPrecision` knobs for the pixel look,
and — critically — **live effects via `<filter>`** (`feGaussianBlur`,
`feDropShadow`, `feColorMatrix`, `feSpecularLighting` for bevel). No per-frame
canvas redraw; we mutate the SVG DOM on edit. A separate **overlay `<svg>`**
(pointer-events isolated) draws selection handles, marquees, and snap guides so
it never pollutes the document tree or exports.

Effect stack maps to a per-object `<filter>` chain:

```typescript
type Effect =
  | { type: "shadow"; dx: number; dy: number; blur: number; color: string; inner?: boolean }
  | { type: "glow"; blur: number; color: string }
  | { type: "blur"; amount: number }
  | { type: "bevel"; depth: number; soft: number }
  | { type: "adjust"; brightness: number; contrast: number; saturation: number };
```

Each maps to standard SVG filter primitives; the order in `effects[]` is the
filter-primitive order, so re-ordering in the panel re-orders the chain. This is
exactly Fireworks' Live Filters list, and it stays non-destructive because the
filter is reapplied from the data every render.

PNG export rasterizes by drawing the serialized SVG into an `<canvas>`
(`new Image()` ← `svg` blob URL → `ctx.drawImage` → `canvas.toDataURL`), at 1×
or 2× scale. SVG export serializes the same tree to a standalone `.svg` string.

---

## 5. Tools & interaction

Left toolbox (one `px-*` glyph each, all distinct per the icon rules):

| Tool              | Glyph (placeholder)     | Behavior                                                                                                       |
| ----------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------- |
| **Select / move** | `px-pointer`            | Click to select, drag to move, marquee to rubber-band; handles to resize, corner to rotate. Shift = constrain. |
| **Subselect**     | `px-pointer-plus`       | Select a single object inside a group; edit a path's anchor points.                                            |
| **Rectangle**     | `px-square`             | Drag to draw; while dragging, a corner-radius knob; Shift = square.                                            |
| **Ellipse**       | `px-circle`             | Drag to draw; Shift = circle.                                                                                  |
| **Line**          | `px-minus`              | Drag endpoint to endpoint.                                                                                     |
| **Pen**           | `px-pen-tool`           | Click anchors, drag for béziers, close to finish. The core vector tool.                                        |
| **Text**          | `px-text`               | Click to place, type into an inline contenteditable, commit on blur/Esc. Uses `shadow-selection.js`.           |
| **Eyedropper**    | `px-eyedropper`         | Sample a fill/stroke color from any object.                                                                    |
| **Hand / zoom**   | `px-hand` / `px-search` | Pan & zoom the canvas (zoom 25%–800%, fit-to-window).                                                          |

Interaction rules:

- **Keyboard** goes through `sdk/system/keyboard.ts` (capture broker). Arrows nudge 1px
  (Shift = 10px); Cmd/Ctrl+Z/Y → the window's `edit.undo` / `edit.redo`; Delete removes selection;
  Cmd+G / Cmd+Shift+G group/ungroup; Cmd+] / Cmd+[ raise/lower; Cmd+A select all;
  Esc cancels the active draw / clears selection.
- **Snapping**: to the pixel grid (default), to other objects' edges/centers,
  and to the canvas center — guides drawn on the overlay svg.
- **Marching-ants & handles** live only on the overlay; the document svg never
  contains selection chrome (clean exports).
- All selection state uses `.is-selected` per the CSS convention.

### Panels (right rail, `yore-sidebar` / `yore-tabs`)

- **Properties** — context panel for the current selection: fill, stroke,
  effects stack (add/remove/reorder), opacity, blend, position/size numeric
  fields, corner radius, text props. This is the Fireworks Property Inspector,
  re-homed to the right rail to fit our window chrome.
- **Layers/Objects** — `yore-tree`: layers → objects, with show/hide/lock toggles,
  drag to reorder (maps to z-order), rename on double-click.
- **Styles & swatches** — saved Styles and a color palette; click to apply.

Toolbar (`yore-toolbar`): new-layer, group/ungroup, align (left/center/right/
top/middle/bottom), distribute, boolean ops (union/subtract/intersect — v1.1),
snap toggle, zoom readout, export button.

---

## 6. Module layout

Per the SDK "leaf logic is bun-testable, DOM is Playwright" split:

```
apps/burst/
  manifest.js        — registry manifest (above)
  index.js           — create() factory: mount, lifecycle, save/load, doc cfg
  template.html      — tpl-burst: toolbox, canvas-wrap, right rail
  style.css          — shadow-scoped, bare selectors, :host([mobile]) overrides
  model.js           — *pure* scene-graph ops: create/clone/move/group/bbox,
                       id allocation, hit-testing math, pixel-snap helpers.
                       NO DOM imports → unit-tested with `bun test`.
  model.test.js      — bun tests for model.js (bbox, hit-test, snap, group)
  render.js          — scene graph → SVG DOM (incremental); filter builders
  serialize.js       — doc ⇄ JSON string; SVG export; migration by `version`
  serialize.test.js  — round-trip + SVG-export snapshot tests (bun)
  tools.js           — pointer-driven tool state machines (select/pen/shape/text)
  export.js          — PNG raster (svg→canvas), SVG/PNG save-to-VFS + download
  panels.js          — Properties / Layers / Styles rail wiring
```

`model.js` and `serialize.js` must import cleanly headless (no
`indexedDB`/DOM at module load) so `bun test` covers the hard geometry and the
save format — the bug-prone parts — without a browser.

---

## 7. Persistence, document-window integration, import/export

Mirrors Paint's wiring exactly (the research grounded this):

- **Mount** with `instanceKey: stat.id`, `document: burstDocumentCfg`,
  `styles: [styleSheet]`, `body: () => loadTemplate("js/apps/burst/template.html", "tpl-burst")`,
  `setup(win, root)` → build `entry`, register it by the window handle, wire canvas.
- **Save** (debounced ~600ms): `markDocumentEdited(win)` on first mutation, then
  `writeById(entry.id, { type: "burst", creator: "burst", body: serialize(entry.doc) })`.
  Flush on `TOPIC_BEFORE_CLOSE` and `pagehide`.
- **Undo**: `createHistory({ snapshot: () => serialize(doc), restore })`,
  exposed as `win._history`. Record _before_ each mutation.
- **Version history / revert**: `win._revert = { enabled, flush, apply }` —
  `apply` records undo then reloads the record (automatic versioning rides on
  the `writeById` overwrite, free from the VFS).
- **Rename-follow**: `followById(entry.id, { onPath, onGone })`, retitle via
  `win.setTitle`.
- **Document config exporter** wires the titlebar "Export ▸" menu:
  ```javascript
  exporter: { formats: ["png", "svg"], build(win, fmt) { … } }
  ```
- **Drafts/recents/new** come for free from the `document:` chrome
  (`draftBody: { type: "burst", creator: "burst", body: "" }`).

**Import**: an empty `body` means "new blank doc" → `model.newDoc(w,h)`. We also
register an **Open-With secondary** for `image` records (embed the bitmap as a
single `BitmapObj`) and for `.svg` files (best-effort SVG→scene-graph import in
`serialize.js`, v1.1 — basic shapes/paths only).

---

## 8. Icons, chrome, theming

- New glyphs drawn into `img/icons/yore/` (never a vendored set): `px-burst`
  (app), `px-burst-doc` (file), plus any tool glyph missing from pixelarticons
  (`px-pen-tool`, `px-eyedropper`, `px-bevel`, etc.). Register each `px-*` class
  in `css/icons.css`, then run `python3 scripts/build-icon-manifest.py`. One
  glyph = one meaning per toolbar.
- All colors from `css/tokens.css`; cursors via `var(--cursor-*)` (crosshair for
  draw tools, `grab`/`grabbing` for hand, `move` for object drag). No hand-rolled
  palette, no per-app dark-mode block.
- Status bar = `<yore-statusbar>` (zoom %, cursor coords, selection count).
- Right rail uses `yore-sidebar` + `yore-tabs`; object tree uses `yore-tree`; numeric
  fields and selects use the shared base controls + `yore-select`.

---

## 9. Collaboration (phase 2, optional)

The scene graph is a structured doc, so it slots into the existing
host/server Yjs model (`sdk/net/yorelink/`) the same way Text/Paint do: map the doc to
a Y.Map of layers/objects, route invites through `burst:join?s=…&k=…`. **Out of
scope for v1** — but the data model is chosen to make it additive, not a rewrite
(no module-level mutable state; doc is serializable; ids are stable).

---

## 10. Build plan (phased, each phase shippable & PR-able)

**Phase 0 — skeleton (1 PR).** Directory, manifest, registry hookup, blank
document window that mounts via `instanceKey`, saves/loads an empty `burst`
record, draws a sized canvas with background. `model.js` + `model.test.js` for
doc create/bbox. Verify: app launches from Start menu, file persists across
reload. Screenshot before/after N/A (new) → after only.

**Phase 1 — shapes + select.** Rect/ellipse/line tools, select/move/resize/
rotate handles, solid fill + stroke in the Properties panel, pixel-snap, undo,
delete, z-order, the Layers `yore-tree`. This is a usable icon editor. Bun tests
for hit-testing and snap.

**Phase 2 — pen, text, bitmap.** Pen/bézier path tool + subselect anchor
editing, text objects (inline edit via shadow-selection), bitmap import
(Open-With image → embedded `BitmapObj`). Serialize round-trip tests.

**Phase 3 — fills & live effects.** Gradients, stroke alignment/caps/joins, the
live-effect stack (shadow/glow/blur/bevel/adjust) via SVG filters, reusable
Styles + swatches.

**Phase 4 — export.** PNG (1×/2×) + SVG export via the document exporter and a
download path; align/distribute; snap-to-object guides.

**Phase 5+ (future / Fireworks parity).** Slices & web export, symbol library,
boolean path ops, frames/animation, bitmap sub-mode (marquee/lasso pixel edits),
collab.

Each phase: run all four CI gates (`bun run lint && bun run format:check &&
bunx tsc -p jsconfig.json && bun test`), drive headless Playwright to reproduce
the feature, commit screenshots under `.screenshots/<branch>/` with sidecars,
open a PR.

---

## 11. Open questions for Eric

1. **Name** — keep **Burst**, or prefer something else (Spark, Forge, Prism,
   Studio)? "Burst" reads nicely next to Paint and nods at the radial-glow
   Fireworks vibe.
2. **Scope of v1** — is "icon/web-graphics editor through Phase 4" the right
   first target, or do you want a thinner Phase-1-only first cut to feel it out?
3. **SVG export fidelity** — is best-effort SVG _import_ worth it (v1.1), or is
   PNG-out + our own native format enough and SVG stays export-only?
4. **Bitmap editing** — Fireworks blurred vector/bitmap with a pixel sub-mode.
   I'm proposing bitmaps are _embedded objects only_ (no marquee/brush on
   them) and Paint stays the raster tool. Agree?

```

```
