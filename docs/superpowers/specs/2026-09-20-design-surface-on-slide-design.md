# DesignSurface on Slide — design note (roadmap I14)

**Status:** S1–S5 landed (S1 #1009, S2 #1004, S3a #1017, S3b #1023, S4 #1039,
S5 draft). Pending on the S4 preview deploy before S5 merges: the two-browser
collab check and a few days of the default running without a second sighting
of the S4 unreproduced overwrite. Read-only peers: #1038.
**Branch:** `wrench-i14-design-surface-note` (base `wrench-plans`, PR #1000)
**Decided already, not relitigated here:** Slide's object select / move /
resize / create move onto a new toolkit widget `DesignSurface`; text runs, the
paint layer, and Play mode stay renderer-owned
(`docs/superpowers/plans/2026-09-19-wrench-roadmap.md` row I14).

Line numbers refer to this branch's tree (`f2757ea88`). "Verified" means read
in the source; anything not verified is marked **unverified** and turned into
an exit criterion in § 5 rather than asserted.

---

## 1. Current anatomy

Three files carry Slide's card editor: the contract
`sdk/platform/renderer/slide-contract.ts` (158 lines), the widget
`sdk/gui/internal/widgets/slide.ts` (247), and the implementation
`sdk/platform/slide-surface.ts` (1245, one class `DomSlideSurface`). The
renderer mounts it for widget kind `"slide"`
(`sdk/platform/renderer/dom-renderer.ts:3110–3150`) and turns each callback
into a typed event. The app driver is `apps/slide/slide-window.ts`
(`createSlideDriver`, line 171), which pushes the whole state down on every
change (`sync()`, 198–218) and commits edits to its model
(`applyObjectChange`, 269–293).

### 1.1 Inventory of `slide-surface.ts`

| Lines | Responsibility | Class |
|---|---|---|
| 52, 56–60 | Selection outline (1px dashed accent, offset 2) and the **single** 8×8 bottom-right resize handle, shown by `.is-selected` | geometry chrome |
| 511–515 | Handle element appended to every object in author mode | geometry chrome |
| 557–565 | `#syncSelection` — toggles `.is-selected` for the one `selectedId` on the active layer | geometry |
| 580–624 | `#pointerDown` — tool dispatch. Hit-test is DOM `closest(".slide-obj")` / `closest(".slide-resize")` (589–590); an object on the *other* layer deselects (591–594); pointer tool → resize / select+move / deselect (595–602); image tool → `onImageRequest` at the click point (603–612); text/button/shape → `#newObject` + `#beginCreate` (613–623) | geometry |
| 626–643 | `#newObject` — mints the id (`crypto.randomUUID`) and the default label / stroke / fill | **app policy living in the renderer** |
| 645–677 | `#move` — live preview by writing `style.left/top`; clamps to the card (653–654); emits one absolute `move` at pointer-up | geometry |
| 679–709 | `#beginCreate` — inserts a preview element at the right z (background objects go before the card paint canvas, 683–685); size = pointer − origin, min 10 (687–690); emits `create` + selection at up | geometry |
| 711–747 | `#resize` — bottom-right only; min 10; x/y never change; **no clamp to the card** | geometry |
| 749–774 | `#globalDrag` — document-level `pointermove/up/cancel` listeners (no pointer capture), cancel restores the origin | geometry |
| 776–796 | `#doubleClick` — text → in-place edit; button/shape → `onObjectEditRequest` (the app opens a dialog) | geometry → content hand-off |
| 810–814 | `#emitSelection` | geometry |
| 1081–1090 | Delete / Backspace → `delete` change | geometry (keyboard) |
| 1071–1080 | mod+Z / mod+Y → `onHistory` | app policy (keyboard) |
| 482–510, 519–555 | `#objectElement`, `#shapeSvg` — text / button / `<img>` (`object-fit: fill`, 508) / SVG shape (`preserveAspectRatio="none"`, 528; `line` is the box diagonal, 536–541) | content |
| 816–950 | In-place text editing: `contentEditable` (818), blur finishes (832), format bar with `document.execCommand` (846–877), run render / DOM→runs serializer (879–950) | content (text) |
| 61–68 | Inactive-layer dimming — pure CSS on `data-layer` (card 1 / bg 0.55; when editing bg: card 0.35 / bg 1) | layers |
| 427–443 | `#render` — `replaceChildren()` then bg paint → bg objects → card paint → card objects. **That append order is the z-order.** | layers |
| 453–480, 952–1054, 1120–1245 | Paint canvases, paint pointer handling, stamp / rect / ellipse / flood fill | paint |
| 71–72 | Paint mode sets `pointer-events: none` on every object | paint ↔ geometry |
| 1057–1068, 798–808, 1093–1113 | In-window Play: keys, button click → `onPlayLink`, transitions | play |
| 257–406 | Present overlay (body-mounted, own CSS 86–108) and PDF export (`#renderPresentationCard` → `pdfBytesFromElementPages`) | present / export |

### 1.2 Facts the rest of this note leans on

1. **Every document change rebuilds the card.** `update()` compares
   `state.document !== this.#lastDocument` (207) and `#render()` starts with
   `replaceChildren()` (435); `Slide.document()` deep-copies on every call
   (`slide.ts:134–140`), so every `sync()` is a new identity. Live drag
   previews work today only because they bypass state and write the element's
   style directly (655–656, 693–694, 724–725).
2. **Single selection, no snap, one handle.** `SlideState.selectedId` is one
   id (`slide-contract.ts:75`); coordinates are `Math.round` of the pointer;
   there is no grid. Min size 10 (688–689, 719–720).
3. **No multi-endpoint, rotation, or aspect model exists.** Nothing to carry
   over.
4. **The renderer owns policy it should not**: default object content
   (626–643) and undo/delete key bindings (1071–1090).
5. **Object rendering CSS is already duplicated** between author
   (`CARD_CSS` 76–83) and present (`PRESENTATION_CSS` 96–107). The DOM builder
   `#objectElement` is shared (280, 285, 438, 440).
6. **Slide does not gate editing for collaboration peers.** The only
   `editable` input is `!entry.playState` (`slide-window.ts:211`);
   `onShareStatus` (`index.ts:227–232`) only updates the chip and the title.
   `y-session.ts:32–34` *describes* connecting/disconnected as read-only, but
   Slide never reads that status to disable the surface (Text does:
   `editable = state === "connected"`, `text/index.ts:561–562`).
   Pre-existing gap; recorded in the matrix, not fixed here.
7. **In-window Play dims background objects; Present does not.**
   `#syncSurfaceState` toggles `.slide-edit-bg` in every mode (446) and the
   dimming rules (61–68) are not mode-scoped, so Play shows background-layer
   objects at 0.55 (or card objects at 0.35 if Play started from background
   editing). `PRESENTATION_CSS` (86–108) has no opacity rules. Almost
   certainly an accident, but it is what paints today.
8. **Stage chrome is renderer CSS.** The grey padded stage and the bordered,
   shadowed card frame are `.slide-stage` / `.slide-card-frame` (35–42), and
   Play swaps them for a black, borderless stage (73–74).

---

## 2. The seam

### 2.1 Recommendation — objects and paint layers become DesignSurface children, realized by narrow renderer-owned content widgets

`DesignSurface` hosts real children (the contract Wrench needs). Slide's
children are two new **capability widgets**, each a thin kind over code that
already exists:

- **`SlideObjectView`** (`sdk/gui/internal/widgets/slide-object-view.ts`, kind
  `"slide-object"`) — renders one `SlideObject` filling its box. Realized by
  the *extracted* `#objectElement` / `#shapeSvg` / `#renderRich` /
  `#serializeRich` and the text-editing block, moved verbatim into
  `sdk/platform/slide-object-dom.ts`. State: `{ object, mode }`. Commands:
  `begin-text-edit`, `end-text-edit`. Event: the existing `SlideTextEdit`
  value (minus `layer`, which the app already knows). Text runs and in-place
  editing therefore "stay where they are": same code, same contenteditable,
  same `execCommand`, still below the renderer boundary.
- **`SlidePaintLayer`** (`sdk/gui/internal/widgets/slide-paint-layer.ts`, kind
  `"slide-paint-layer"`) — one paint canvas. Realized by the extracted paint
  block (`sdk/platform/slide-paint.ts`). State: `{ paint, width, height,
  active, tool, color, size }`. Event: `SlidePaintChange` (minus `layer`).

The `Slide` widget survives as the **player/exporter**: in-window Play,
Present, and PDF keep using `#renderPresentationCard`, which calls the *same*
`slide-object-dom.ts` functions. One DOM builder, four consumers — so author
and present cannot drift in structure. (The CSS duplication in § 1.2 (5)
collapses into one exported string as part of the extraction.)

Slide's author view (`apps/slide/view.ts:168`, today `new Slide()`) becomes
a composition the app owns, exactly the shape Wrench will write:

```ts
const items = computed(() => [            // array order = z-order (§ 1.1, 427–443)
  paintItem("bg"),                        // selectable:false — full-card box
  ...bgObjects.map(itemOf),               // selectable: layer === "bg"
  paintItem("card"),
  ...cardObjects.map(itemOf),             // selectable: layer === "card"
]);
new DesignSurface()
  .bindSize(cardSize).bindItems(items, contentFor)   // → SlideObjectView | SlidePaintLayer
  .bindSelection(selection).bindTool(tool)
  .onChange(applyDesignChange).onActivate(editOrOpenDialog);
```

Three consequences for the app, all inside S3:

- **The stage holds two widgets.** `view.ts:168` has one
  `stageHost = new Slide()`. After migration the stage is a `Box` holding the
  DesignSurface (author) and the `Slide` player (Play), toggled by the
  existing `playActive` signal with `bindVisible`.
- **Author stage chrome moves to fluent styling** (§ 1.2 (8)): the app
  reproduces the 20px padded `fg(0.06)` stage and the bordered, shadowed
  frame on Boxes. It is inside the byte-diff.
- **`itemsOf` must keep item identity.** Model objects use `w`/`h`
  (`slide-window.ts:287–288`); `DesignItem` uses `width`/`height`, so items
  are wrapper objects, and they must be reconciled per id and reused when
  unchanged (the `each()` rule in `gui-apps.md`, tasks' `syncFromVfs`).
  Rebuilding them per `sync()` would remount every object view on every
  selection click.

How the four Slide-specific constraints map, without a "layer" concept in the
widget:

| Today | On DesignSurface |
|---|---|
| Interleaved z: bg paint / bg objects / card paint / card objects (436–440) | Items are one flat array; array order is z-order (the Wrench document model already says so). Paint layers are ordinary items. |
| Other-layer object click deselects (591–594) | `selectable: false` — the item renders but hit-testing falls through to the artboard, which deselects. |
| Inactive-layer dimming (61–68) | The app's content factory applies `.opacity()` from a layer signal. Verified: `Widget.opacity` exists (`widget.ts:241`). |
| Paint mode disables objects (71–72) | `DesignTool { kind: "interact", id }` (§ 4): the capture layer and every other item go pointer-transparent, so the active paint canvas receives pointers even though later items sit above it. |

### 2.2 In-place text editing under a capture layer

Today `#pointerDown` bails when the target is inside a contenteditable (583)
and blur ends the edit (832). Under a capture layer neither works by itself:
the layer would swallow the caret-placing click, and a layer that consumes
pointerdown can suppress the focus move that produces the blur. So editing is
an **explicit tool state**, not an emergent one:

1. Double-click → `onActivate(id)`. App sees a text object → sets
   `tool = { kind: "interact", id }` and calls `view.beginTextEdit()`.
2. While `interact`: capture layer `noPointer()`; every other item wrapper
   `noPointer()` and inert; item `id` is *not* inert; selection chrome hidden
   for `id` (the contenteditable shows its own accent ring, 53–55).
3. A press on the artboard outside `id` reaches the DesignSurface root (nothing
   above it takes pointers) → `onDismiss()` → app calls `view.endTextEdit()`
   and restores the pointer tool. Blur still ends the edit as today (clicking
   the toolbar), and `SlideObjectView` emits `SlideTextEdit` either way; the
   app resets the tool when the edit event arrives.
4. The format bar stays private to `SlideObjectView`. **Parity item:** today
   it is a child of `.slide-card-frame`, outside the card's `overflow: hidden`
   (39–47, 194), so it never clips. Inside an item wrapper under a clipping
   artboard it would be cut off near the right edge. S3 settles it against
   a reference screenshot of a text object at x≈600, y≈0
   (candidates: the artboard does not clip while `interact` is active; or the
   bar flips left the way it already flips below at y<28, line 875).

Button/shape double-click keeps today's behavior: `onActivate` → the app's
existing `editButton` / `editShape` dialogs (`slide-window.ts:731–734`).
`SlideObjectEditRequest` disappears.

### 2.3 Rejected alternatives

- **(a) Each object becomes an existing toolkit widget** (`Button`, `Image`,
  `VectorCanvas`, `RichTextEditor`). Rejected on evidence: `RichTextEditor`
  is an HTML-document editor with a single `"word-processor"` profile
  (`rich-text-contract.ts:8`; API is `getHtml/setHtml`, embeds, highlights) —
  Slide stores runs, and a 14px/1.3 VT323, 4px 6px box would need a second
  profile plus a runs⇄HTML adapter. `VectorCanvas` is a whole scene editor
  with its own pointer protocol (`vector-canvas.ts:40–84`), not a
  stretch-to-box primitive. And Present/PDF rasterize *renderer DOM*
  (`pdfBytesFromElementPages`, 402): toolkit-widget content would be a second
  painter for the same objects — the exact "two renderers that drift" the
  Wrench plan rejects (plan lines 34–36) — unless Present and PDF are ported
  too, which the locked decision excludes.
- **(b) Geometry-only overlay above the unchanged `Slide` surface.** It does
  not violate native-identity ownership (only rects cross), but: (1) live
  preview would have to go through `document()`, and § 1.2 (1) shows that is a
  full `replaceChildren()` per pointermove, reloading both paint images
  (469–477); otherwise content sits still while an empty outline moves —
  a regression from 655–656. (2) Text editing needs a pointer hole through the
  overlay onto a region of another widget. (3) Hit-testing exists twice unless
  `#pointerDown` is gutted anyway. (4) Decisive: it never hosts a child, so it
  does not prove the capture-layer-above-real-widgets and inert-subtree paths
  that are the reason I14 runs before Wrench F1.
- **(b′) Overlay plus a cheap `previewRects` state on `Slide`.** Fixes (1)
  only. Kept as the **fallback** named in § 6, stop condition 2.
- **Compose the author stack inside the `Slide` widget** (in `sdk/gui`) so the
  app API does not change. Rejected: the app would never touch
  `DesignChange`, so Slide would not exercise the contract Wrench consumes.

### 2.4 What this costs versus what the roadmap row assumed

The row reads as "move four gestures". The code says the gestures are
inseparable from stacking: the card paint canvas sits *between* background
objects and card objects (436–440), and the eraser paints opaque white
(`ERASER`, 31), so order is visible. Objects cannot leave the old surface
without the paint canvases leaving with them. The decision stands — paint
*code* stays renderer-owned and unchanged — but the single `slide` kind
becomes three kinds, and `Slide` shrinks to a player. That is roughly double
the naive estimate (§ 7).

---

## 3. Is DesignSurface composable inside `sdk/gui`?

**Yes, with one small renderer addition (subtree inert). No new renderer
contract.** Precedent: `CardTable` (`sdk/gui/card-table.ts`) is a full
drag/drop scene composed from `onPointer` (123, 164, 331), `capturePointer`
(844) and `measure()` (665, 893).

| Need | Finding |
|---|---|
| Pointer capture | `onPointerStream({ capture: true })` calls `capturePointer` on down (`widget.ts:1613–1615`) → renderer command `capture-pointer` → `element.setPointerCapture` and a tracked capture (`dom-renderer.ts:5827–5838`). Real capture — better than today's document listeners (749–774): move/up keep arriving outside the window and `cancel` is delivered. |
| Measuring | `rect()` = `measure()` (`widget.ts:309`), a closed `Rect` of client coords (`types.ts:1463`). Measure once at gesture start; the surface lives in a scroller, so re-measure on each `down`, never cache. |
| Positioning / chrome | `absolute/left/top/w/h/z`, `noPointer()` (1364), `cursor()` (285, 1333), `opacity()` — all verified. `SelectionMarquee` is exactly that composition (`selection-marquee.ts`: `absolute().z(1).noPointer()` + `frame()`), so DesignSurface may construct it (it is "system-owned" for *apps*, not for `sdk/gui`). Handles are eight small `Box`es. |
| Double-click | `onDoubleClick` exists, driven by `clickCount` (`widget.ts:1521–1525`). |
| Context menu | `onRightClick` → `RightClickSample` (1552–1570); the widget adds the hit item id. |
| **Inert subtree** | **Missing.** `SemanticsState` has `focusable`/`tabIndex` per node (`types.ts:1300–1301`, applied at `dom-renderer.ts:2741–2743`) and no subtree modifier. The DOM renderer already uses native `inert` privately (`window-frame-renderer.ts:906, 966`). Addition, in the S3 conversion PR with `DesignSurface`: `SemanticsState.inert?: boolean`, `Widget.inert(value = true)`. `applySemantics` receives partial patches (`dom-renderer.ts:5740`), so the write matches the other semantic fields: `if ("inert" in changes) element.inert = !!changes.inert`. A patch that omits `inert` leaves the element's current inertness unchanged. A closed boolean a second renderer can implement ("skip this subtree for focus, hit-testing and AT") — passes `platform-layering.md`. Consequence to design around: inert also removes the subtree from hit-testing and the accessibility tree, which is why `interact` must un-inert its item. |
| HiDPI handle hit-testing | Not a rendering question: hits are computed in `design-surface-geom.ts` from `clientX/Y − rect()` in CSS px against item rects, never from DOM targets, so DPR does not enter. `PointerSample.pointerType` is available (`widget.ts:1603`) to widen handle slop for touch. |
| html-in-canvas compositor | The surface is an ordinary widget subtree inside the window host; the compositor keeps DOM live for hit-testing, and only *nested hosts* miss hits (`compositor.ts:1367–1376`). **Unverified in a browser** for a capture layer over canvases: every canvas box is punched out and blitted separately (`.claude/rules/workers.md`), and Slide interleaves two canvases with DOM siblings. Today's surface has the same interleave, so parity is expected — but it is an exit criterion for S3, run with `--enable-features=CanvasDrawElement`, not a claim. |

Stacking note: item wrappers must **not** set `z` — DOM order is the z-order;
a wrapper with its own z-index would form a stacking context per item and
break the interleave. Only the chrome layer (outline, handles, marquee) and
the capture layer sit at explicit `z` above all items.

If any of this turns out to need a native handle or a widened signature, the
plan's instruction holds: stop and write it up (§ 6).

---

## 4. Contract review

### 4.1 `DesignChange` vs `SlideObjectChange`

| | `SlideObjectChange` (contract 94–116) | Plan `DesignChange` | v1 |
|---|---|---|---|
| create | carries a finished `SlideObject`; renderer mints id + defaults (626–643) | `{ token, x, y, width, height }` | Plan shape, plus `dragged: boolean`. Moves id/default policy to the app, where `model.ts:153` `newObject` already lives. |
| move | one id, **absolute** x,y, clamped to the card | `{ ids, dx, dy }` | Plan shape. The widget clamps the *union* of the moved rects so one uniform delta is valid for every id; the app adds the delta. Absolute per-item positions would make group moves diverge under clamp. |
| resize | id + x,y,width,height (x,y constant today) | same | Same. x,y now really change (8 handles). |
| delete | yes | — | Not a widget change. Keyboard belongs to the app (plan); Slide's Delete/Backspace and undo/redo (1071–1090) move to `window.onKey`, gated on the sample's `inText` — which replaces `if (this.#editing) return` (1070). |
| `layer` | on every change | — | Dropped. Only active-layer items are selectable, so the app resolves layer by id. Object ids are `"obj-" + rand()` (`model.ts:153`), unique across layers. |
| selection | `SlideSelectionChange { id, layer }` | `bindSelection(sig string[])` | Plan shape; Slide gains multi-select for free. Dialog/edit verbs act on the first id. |

### 4.2 What Slide needs that the plan lacks

- `selectable?: boolean` on `DesignItem` (§ 2.1) — distinct from `locked`.
- `DesignTool { kind: "interact"; id }` + `onDismiss` (§ 2.2) — text editing
  and paint. Wrench will reuse it for in-place caption editing (parity § 3,
  "typing edits the sticky property") and F8 containers.
- A click-place create: the image tool inserts at a point (603–612) and sizes
  from the decoded image (`slide-window.ts:307–310`). Covered by
  `create.dragged === false`; the app ignores the rect's size.
- `.focusable()` behavior: the card is `tabIndex = 0` and has a `focus`
  command (191, 224); the DesignSurface root must take focus on press so the
  window keymap sees an un-`inText` target.

Checked and **not needed** for Slide parity: layers as a widget concept
(flat array suffices); two-endpoint lines (`line` is a box diagonal,
536–541); rotation (no field); aspect lock (`object-fit: fill`, 508 — images
stretch today). Shift-to-keep-aspect is cheap in `applyResize` and useful to
both apps, so it goes in the geom leaf as an option, off by default.

### 4.3 What Wrench needs that Slide does not

Grid snap + visible dots, alt-bypass; `locked` (Format ▸ Lock Controls,
parity § 3); `resizeSurface` grip; min/max size; the alignment helpers.
Slide passes `grid(1)`, `showGrid(false)`, no surface grip. Containers (F8,
nested surfaces) are out of v1; nothing below blocks them.

### 4.4 Final v1 contract

```ts
interface DesignItem {
  id: string; x: number; y: number; width: number; height: number;
  minWidth?: number; minHeight?: number;
  resizable?: boolean;      // default true
  selectable?: boolean;     // default true; false = rendered, hit falls through
  locked?: boolean;         // default false; selectable but no move/resize
}
type DesignTool =
  | { kind: "pointer" }
  | { kind: "create"; token: string }
  | { kind: "interact"; id: string };   // item `id` receives input; nothing else does
type DesignChange =
  | { type: "create"; token: string; x: number; y: number; width: number; height: number;
      dragged: boolean }                // false = click; app supplies the default size
  | { type: "move"; ids: string[]; dx: number; dy: number }
  | { type: "resize"; id: string; x: number; y: number; width: number; height: number }
  | { type: "resizeSurface"; width: number; height: number };

new DesignSurface()
  .bindSize(sig) .grid(n) .showGrid(bool) .surfaceResizable(bool) .minItemSize(n)
  .bindItems(sig, (item) => Widget)     // retained by item identity; array order = z
  .bindSelection(sig /* string[]; the widget writes it */) .bindTool(sig)
  .onChange(fn) .onActivate(fn /* id | null */) .onDismiss(fn)
  .onContextMenu(fn) .onGesture(fn /* "begin" | "end" */)
```

Bounds: the plan clamps move, resize, and create to the surface. Slide today
clamps only move (653–654); resize and create can run past the card edge
(687–690, 718–721) and are hidden by `overflow: hidden` (51). v1 clamps all
three for both apps. Invisible on screen, but saved geometry differs for an
object dragged past the edge — an **intentional** change, in the matrix.

Unchanged from the plan: the widget never mutates items; one change per
gesture; pure math in `sdk/gui/design-surface-geom.ts`. One rule added for
collaboration: if `bindItems` changes mid-gesture and a dragged id is gone,
the gesture cancels silently; otherwise it continues from the original rects
(today a remote update mid-drag rebuilds the DOM under a still-running
`#globalDrag`).

---

## 5. Migration plan

S1 and S2 are each their own PR and do not put `DesignSurface` next to the
hand-rolled author path. **S3 is one PR.** The roadmap rule is one PR for the
shared piece, the converted consumer, the parity check, and deletion of the
replaced path (`docs/superpowers/plans/2026-09-19-wrench-roadmap.md`, "Rules
for every infrastructure step"). S3 therefore lands the widget, Slide's author
migration, text editing, the parity matrix, and deletion of the legacy author
path together. There is no `yore.slide.designSurface` flag and no follow-up
PR that keeps the old path alive. Every step is verified against a reference
render from `origin/main` on a second port (`CLAUDE.md` workflow;
`scripts/visual/capture-shell.mjs:22` already opens
`/Home/Visual Regression.slide`).

**S1 — Extract, no behavior change.** Split `slide-surface.ts` into
`slide-object-dom.ts` (482–555, 816–950, object CSS 76–83 unified with
96–107) and `slide-paint.ts` (453–480, 952–1054, 1120–1245);
`DomSlideSurface` keeps orchestration. *Verify:* byte-identical author, Play,
Present, PDF page raster. *Deletes:* the duplicated present CSS.

**S2 — Geometry leaf.** `sdk/gui/design-surface-geom.ts` + tests (`snap`,
`hitHandle`, `applyResize` incl. keep-aspect, `marqueeHits`, union
`clampMove`, `nudge`, align set). Pure; parallel with S1. S3 is its first
consumer.

**S3 — Convert Slide, prove it, delete the old author path.** One PR:
`sdk/gui/internal/widgets/design-surface.ts`; `Widget.inert` + `SemanticsState.inert`
(the guarded `applySemantics` write in § 3); kinds `slide-object` and
`slide-paint-layer` (contract types, renderer mount, recording-renderer
tests); `apps/slide/view.ts` + `slide-window.ts` compose the author stack
(two-widget stage, stage chrome as Box styling — § 2.1) and translate
`DesignChange`; `slide-adapter.ts` gains an identity-preserving
`itemsOf(stack, layer)` with a bun test that unchanged objects keep their
item object; `interact` tool, `onDismiss`, begin/end edit commands,
format-bar clipping decision, Delete/undo/redo moved to `window.onKey`.
Run the parity matrix below against `origin/main` and fix before the PR
opens. The new path is the only author path in the commit that adds it.
Delete, in that same PR, from `slide-surface.ts`: CSS 52–72, handle creation
511–515, `#syncSelection`, `#pointerDown`, `#newObject`, `#move`,
`#beginCreate`, `#resize`, `#globalDrag`, `#doubleClick`, `#emitSelection`,
the author half of `#keyDown` (1069–1090), author `#render`. From
`slide-contract.ts`: `SlideTool`, `SlideObjectChange`,
`SlideSelectionChange`, `SlideImageRequest`, `SlideObjectEditRequest`,
`SlideHistoryAction`, and `SlideState.{tool, paintTool, paintColor,
paintSize, selectedId, editable, layer}`; the matching events in `types.ts`
and handlers in `slide.ts:206–234`. `Slide` keeps `document / activeCard /
mode("present") / presentation / exportPdf / onPlay*`. Update
`.claude/rules/document-windows.md` ("Slide: `Slide`" → the composition),
the widget list in `.claude/rules/gui-apps.md`, and `slide.test.ts` /
`slide-adapter.test.ts`. *Exit:* pointer-tool parity on both layers; paint
strokes land on the active layer with objects above it; capture-layer hits
correct under `CanvasDrawElement`; card switch with 50 objects no slower
than `main` (measure, § 6); caret placement, IME composition, bold/italic/
underline round-trip through runs; blur-to-toolbar ends the edit once; the
matrix below matches, including the intentional diffs.

### Parity matrix (S3)

| Case | Expectation | How |
|---|---|---|
| Card layer, each kind (text plain, text rich, button, image, rect / ellipse / line) at rest | byte-identical with selection cleared | reference diff |
| Background layer editing: dimming 1 / 0.35, card-layer objects not selectable | identical render; click on a card object deselects | diff + probe |
| Selected state | **intentional change**: 8 handles replace the single corner | eyeball, after-only shot |
| Move: clamp to card; Resize: min 10 | same numbers in the saved JSON | probe model |
| Create text / button / shape by drag; image by click | same model output; click-without-drag now yields the app default size instead of 10×10 — **intentional** | probe |
| Paint mode, all seven paint tools, both layers; eraser over a bg object | identical pixels | diff of `paint` data URL |
| Resize / create past the card edge | **intentional change**: clamped to the card (§ 4.4) | probe model |
| In-window Play: button links, script buttons, arrows / Esc, transitions | unchanged (still `Slide`) | probe |
| In-window Play render, started from card editing and from background editing | S3 deletes `SlideState.layer` and CSS 61–68, so the player would stop dimming (§ 1.2 (7)). Decide in that same PR: keep a mode-scoped rule for byte parity, or drop the dimming as an **intentional fix** (recommended — Present already renders undimmed) | diff both start states |
| Present overlay + navigation | unchanged | diff |
| PDF export | identical page rasters | hash pages |
| Undo / redo | one step per gesture (`history.commit()` in `scheduleSave`, `slide-window.ts:232`); disabled while sharing (715) | probe |
| Collaboration host ↔ peer | remote change re-renders and clears selection (`applyCollab`, 719–722); mid-gesture remote change follows § 4.4 | PR preview, two browsers (no relays in the sandbox) |
| Read-only peers | **no gate exists today** (§ 1.2 (6)); behavior unchanged; follow-up issue | note only |
| Document window: dirty flag on first local gesture only; drafts; revert | unchanged | `document-windows.md` checklist |
| Dark theme; `--force-device-scale-factor=2` | handles crisp, hits correct | screenshots |

---

## 6. Risks and stop conditions

1. **Compositor × interleaved canvases × capture layer** (unverified, § 3).
   *Stop* if, under `CanvasDrawElement`, the paint canvases composite in a
   different order than their DOM position or the capture layer misses hits.
   Escalate with a minimal repro; do not add a compositor pump.
2. **Per-object widgets make card switches slower.** Today a switch — and
   every other `sync()`, a selection click included (§ 1.2 (1)) — is one
   `replaceChildren()`; after, a switch is N widget mounts and a selection
   click is zero, provided `itemsOf` keeps identity (§ 2.1). The comparison
   should favor the new path; measure it anyway. *Stop* if a 50-object
   card switches measurably slower than `main` and keyed retention does not
   fix it; fall back to (b′) for Slide and say plainly that child hosting is
   then unproven before Wrench F1.
3. **Text editing under `interact`**: focus, IME, the `execCommand` saved
   range (855–864), inert toggling on a focused subtree. *Stop* if
   composition or caret breaks in a way that needs the app to hold a native
   selection — that is a renderer contract, to be written up first.
4. **Two painters.** Mitigated by the shared DOM builder (S1). *Stop* if an
   author render and a present render of the same card cannot be made
   byte-identical after S1 — something other than the builder is styling
   objects.
5. **Composition needs a native handle or a widened signature.** *Stop*
   (plan, "Toolkit additions").
6. **Keyboard regressions**: mod+Z reaching app history while a text edit is
   active. Guarded by `inText`; covered in S3's exit list.
7. **Scope creep into the read-only-peer gap.** Out of scope; file an issue.

---

## 7. Effort

| Step | Size | Parallel with |
|---|---|---|
| S1 extract | S (1 PR, mechanical) | S2 |
| S2 geom leaf + tests | S | S1 |
| S3 widget + Slide conversion + text edit + parity + delete the legacy author path | **L** — one PR: three new files in `sdk/gui/widgets`, two renderer kinds, the app rewrite, the matrix, and deletion of the replaced path | — |

Three PRs, about double a "move four gestures" reading of the roadmap row,
because the paint canvases have to move with the objects (§ 2.4). Critical
path: S1 → S3a → S3b → S4 → S5; S2 is off-path until S3a.

## S3a boundary correction

The generic `interact` routing in §2.1/§4.2 ships in S3a: disable the capture
layer and un-inert only the designated item. Paint is its first consumer;
there is no paint-specific behavior in DesignSurface.

Text editing, begin/end edit commands, format-bar placement, and app keyboard
integration (including Delete, undo/redo and arrow nudging) remain S3b. With
the flag on, text editing cannot be entered and these keys do nothing in S3a.
The revised flag-on acceptance covers selection/multi-selection/marquee,
move/eight-handle resize/snap, inert children, paint and erase on both layers,
and an at-rest visual difference inventory. Flag-off parity is unchanged.

Hit testing excludes `selectable:false` items, including the full-card paint
items. They cannot block eligible items below them. Thus a click on an inactive
object clears selection when no eligible object lies beneath it; overlapping
eligible objects remain reachable. This resolves the ambiguity between the
full-card paint items and §2.1's “falls through to the artboard” wording without
adding a second hit-test policy or a layer concept to the widget contract.

### Rulings recorded for S3a (Eric, 2026-09-20)

1. **Compositor (§6 item 1).** The `CanvasDrawElement` empty-artboard result
   is `paintDescendantCanvases` clearing full-card canvas boxes after DOM
   rasterization. It reproduces on S1, so it is not S3a's: the S3a criterion
   is "no worse than S1", which holds. The bug is tracked separately; no pump
   and no per-app compositor branch.
2. **Test gate.** Two load-sensitive timeouts are pre-existing on `main`:
   `scripts/migrate-toolkit-class-imports.test.js` (15 s) and the
   renderer-import category check (5 s). The gate counts as green when only
   those fail, and the report says so.
3. **Performance (§6 item 2) - ruling.** The literal "not slower than main"
   bar is replaced by an absolute budget: a 50-object card switch completes
   in **<= 8 ms median** (half a 60 Hz frame) and a <=5-object card in
   **<= 2 ms**, measured as in the S3a verification report (30 alternating
   switches, first five discarded, through the retained flush and one forced
   layout read, instrumentation off). S3a measures 4.9 ms and 1.2 ms: pass.
   The 47.5 ms switch was a kernel slider-admission flush per child mutation,
   fixed. The residual is the inherent cost of real retained children (51
   disposals + 51 mounts + one apply), which is the point of the widget. No
   keep-alive wrapper cache: it would trade memory and disposal semantics for
   a difference nobody can perceive. S4's parity pass re-measures against
   this budget.
4. **Hit testing.** Only `selectable:false` items fall through; the topmost
   selectable item wins, locked or not. On the background layer this differs
   from S1 by design: S1's inactive card paint canvas swallows every click
   there, so S1 cannot click-select background objects at all.
   Accepted as an intended fix; S4 lists it under known differences.

## S3b decisions

1. **Editing is state, not a command pair.** §2.2 sketched
   `view.beginTextEdit()` / `endTextEdit()`. `SlideObjectView` instead takes
   `editing(on)` / `bindEditing(signal)`: the app derives it from the tool
   (`interact` on that item), so there is no held widget reference and no
   second source of truth. Leaving `editing` commits and reports through
   `onTextEdit`, exactly as blur does.
2. **Format bar (§2.2 item 4).** The artboard does not clip while `interact`
   is active. Verified against S1 with a text object at x=590, y=0: same bar
   position, unclipped. The bar keeps its above/below flip.
3. **A press in the designated item's subtree never dismisses**, even outside
   the item's rectangle (the format bar). The wrapper marks its own press
   before the artboard sees it.
4. **Keyboard.** Delete/Backspace, undo/redo and arrows arrive through
   `Window.onKey` as value commands from a pure mapper. Arrows follow the
   geometry leaf's `nudge`: one grid step, Shift resizes from the south-east
   corner, Ctrl forces one pixel. S1 has no arrow nudge; this is new, and S4
   lists it. Delete removes every selected object.
5. **Real double-click.** S1 never receives `dblclick` (pointer-down
   re-render). The flagged path does; S4 lists it as an intended fix.
6. **Shared fix.** `SlideTextEditor`'s format buttons read
   `window.getSelection()`, which inside a shadow root is retargeted and
   collapsed, so the commands did nothing after a mouse selection - on S1 too.
   They now read the shadow root's selection.
No public `DesignSurface` contract changed. `toolkit.ts` additionally exports
the geometry leaf's `nudge` as `nudgeDesignItems`.

## S4 decisions

1. **Default flipped.** `slideDesignSurfaceEnabled` is true unless the stored
   value is exactly `"0"`; the old `Slide`-widget author path stays reachable
   through that opt-out until S5 deletes it. Play, Present and PDF still
   render through `Slide` on both paths.
2. **An open text edit commits before its item retires.** The driver ends the
   edit synchronously (`endTextEdit`: clear, `sync`, `flush`) before a card
   switch, tool or layer change, Play or Present, and the renderer view
   commits on `dispose` as a second line. Typing is never dropped by a
   navigation; S3b's uncovered path is closed.
3. **Play dimming (matrix row "Play render started from background editing").**
   Unchanged in S4: Play still renders through `Slide`, and both start states
   are pixel-identical to S1. The decision whether Play keeps dimming the
   inactive layer belongs to S5, when `SlideState.layer` goes; the
   recommendation stands (drop it - Present already renders undimmed).
4. **Read-only peers.** No gate exists on either path (§1.2 (6)); S4 measured
   the same behaviour on S1 and the new view and filed the follow-up issue
   rather than adding one here.
5. **Compositor.** Under `CanvasDrawElement` the artboard is still empty on
   both paths (the `paintDescendantCanvases` bug, tracked separately) while
   selection and drags work; "no worse than S1" holds. PR #1025 is a draft
   fix and this step does not depend on it.
6. **Perf guard.** `design-surface.test.ts` asserts that replacing 50 items
   in a window that also holds a Slider produces exactly one renderer batch
   (151 on the pre-#1020 kernel). No wall-clock assertion.

## S5 decisions

1. **Play dimming dropped.** In-window Play no longer dims either layer
   (S1 dimmed the background layer at 0.55 when started from card editing and
   the card layer at 0.35 when started from background editing, because the
   author sheet's `.slide-edit-bg` rules were still in force). Present and
   PDF already rendered both layers at full opacity, and a player that shows
   the document as the audience will see it is the point of Play. This is the
   only intended pixel difference between S5 and the S4 head. S5's
   verification found the same author rules had been dimming the background
   layer in PDF export too (S1-S4 exported it at 0.55); PDF now matches
   Present.
2. **`SlideState` is `{ document, card, mode }`.** `tool`, `paintTool`,
   `paintColor`, `paintSize`, `selectedId`, `editable` and `layer` are gone
   with the events that carried them (`slide-selection-change`,
   `slide-object-change`, `slide-image-request`, `slide-object-edit-request`,
   `slide-paint-change`, `slide-history`). `SlidePaint` takes its own narrow
   `SlidePaintState` instead of the widget state.
3. **`objectElement(object, layer)`** has no author mode: the south-east
   resize handle it used to append was the old path's only mode-specific
   output. `SlideObjectView` and `SlideObjectViewState` lose their `mode`.
4. **The opt-out flag is gone.** `slideDesignSurfaceEnabled` and
   `localStorage["yore.slide.designSurface"]` no longer exist; the author
   view is unconditional.
