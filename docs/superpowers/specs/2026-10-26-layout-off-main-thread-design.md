# Per-window scene layout off the main thread (#1974)

**Status:** design, for review (epic #1975, layer 3; pairs with #1962 painter
workers and the #1973 app-worker split)
**Written:** 2026-10-26 against `bb19a3d67`

---

## 0. Corrections to the ticket's premise

1. **Yoga and text measurement are not where a heavy window's layout time
   goes.** The ticket proposes moving "Yoga + text measurement" off the main
   thread. Measured on Glyphs (5,493 widgets), one cold `SceneLayout.flush`
   costs 170–206 ms of main-thread time, and of that:

   | Part of `SceneLayout.flush` (Glyphs, cold, CPU profile self time) | ms | share |
   |---|---:|---:|
   | Yoga `calculateLayout` (wasm), measure callbacks included | 12–13 | ~6 % |
   | text measurement inside it (`measureText`/`intrinsicText`/`inlineParagraph`) | 0.2–0.4 | <1 % |
   | Yoga style setters across the binding (`dispatchSetter`, `YogaLayoutBox.update`, `#applyStyle`, `setPadding`/`setGap`/`setMargin`/`setPosition`) | ~30 | ~15 % |
   | the per-node JS pass in `scene-layout.ts`: `flush` body, `resolveWidgetStyle`, `widgetPaintContext`, `defined`, `#decideScrollbars`, `plainEqual`/`plainClone` | ~95 | ~45 % |
   | sucrase's down-levelled `?.`/`??` helpers (`_optionalChain`, `_nullishCoalesce`) in those same files | ~33 | ~16 % |
   | the rest (scene walks, motion `present`, small wasm frames) | ~35 | ~17 % |

   So the unit that has to move is **the whole `SceneLayout.flush`** — style
   resolution, the multi-pass settle loop, Yoga, and text — not Yoga and
   shaping alone. Moving only those would move ~5–20 % of the cost.
2. **Text shaping stalls are already #1984's.** A 118 K-character paragraph
   measured on main is now an estimate plus an exact answer from
   `skia-measure-worker.ts`. That class is handled; what remains on main is
   paint of such a paragraph (#1971) and the per-node layout pass above.
3. **A hover relayouts the whole window.** Hover, press and focus are layout
   *inputs* (`interaction` in `SceneLayoutEnvironment`, the `presentationPath`
   in `SkiaTree.#layoutInputs`, `skia-renderer.ts:1294`), and `SceneLayout`
   re-resolves every node on every pass. A hover over a Glyphs tile changes
   **4–9 of 5,493** laid-out nodes, all style-only, and costs **30–41 ms** on
   main, every time the hovered widget changes. A scroll step changes 5,425 of
   them (every descendant's absolute rect moves) and costs 39 ms.

The ticket's goal stands: no window's layout may stall the other windows. The
measurements change what moves (§ 1), what crosses (§ 4) and what must stay
on main (§ 6–8). They also show a second, independent fix — incremental style
resolution — that this design recommends regardless (§ 13).

## 1. Decision

A window whose layout is expensive runs its **whole scene layout in a layout
worker**: a replica `RetainedScene` fed by the same `RenderPatch` batches the
main scene receives, a `SceneLayout`, Yoga, and a `SkiaText` on its own
CanvasKit with the same font bytes. The main thread keeps the authoritative
scene, input routing, focus, hit testing and painting, and **composites the
last completed layout** it has received. Windows whose layout is cheap keep
today's synchronous layout unchanged.

```text
main thread                                       layout worker (pooled, ≤ 2)
──────────────────────────────────────            ───────────────────────────────────
WidgetRenderer.apply(tree, patches)  ──patches──▶ replica RetainedScene (per window)
SkiaTree.flush(): build LayoutRequest ──request──▶ SceneLayout.flush(replica, env)
  (the #layoutInputs value it already               + SkiaText (own CanvasKit, same fonts)
   builds, plus motion time)                        + SkiaWidgetMotion
ThreadedLayout: last completed output ◀─delta──── changed LaidOutNodes + removed ids
painter · hit test · scroll · resize events          (diffed against what main holds)
read the last completed output
```

- **Escalation, not migration.** A window moves to the worker when its scene
  is large before it is laid out (≥ 1,500 widgets, ~55 ms at the measured
  ~37 µs per node per pass) or when one of its synchronous flushes took
  ≥ 33 ms (two frames; § 17). It stays escalated for the rest of its life (no flapping). The
  taskbar (78 nodes, worst flush 1.9 ms), Settings (174 nodes, 6 ms), Help
  (326 nodes, 15.5 ms cold) never escalate; Glyphs (5,493 nodes) escalates
  before its first layout; a mid-sized window such as Wrench's form designer
  (673 nodes) escalates only once one of its flushes actually exceeds 33 ms.
- **A renderer setting:** `localStorage["yore.skia.layoutThread"]` =
  `"auto"` (the policy above), `"always"` (every window), `"off"` (today).
  The default is decided by the Phase 2 measurements (§ 15); the browser Skia
  renderer is the only host that offers it (§ 11).

## 2. Measurements (Phase 1)

**Environment:** HeadlessChrome 155.0.0.0 via agent-browser
(`--no-sandbox --use-angle=swiftshader --enable-unsafe-swiftshader`), browser
Skia renderer (`?renderer=skia`), SwiftShader WebGL, 10 reported cores, dpr 1,
`crossOriginIsolated: true`, `python3 dev-server.py` (the production-shaped
sucrase path), macOS 27.0. **Load average 7.8–31 during the runs** (CI shares
this Mac); every number below is from that range, and the control rows were
taken in the same session.

Method: an in-page probe wrapped `SceneLayout.prototype.flush`,
`YogaLayoutBox.prototype.calculate` and the environment's text callbacks
(live module instances, no code change), a `requestAnimationFrame` heartbeat
with a long-task observer, a Chrome CPU profile across a Glyphs launch, and a
prototype layout worker that mounts the real Glyphs scene and lays it out
with real CanvasKit and the real fonts. The probes, the prototype worker,
the profile analyzer, the commands and the raw outputs are in
[`2026-10-26-layout-off-main-thread-measurements.md`](2026-10-26-layout-off-main-thread-measurements.md),
run against `bb19a3d67`.

### 2.1 How much of a heavy window's frame is layout

`yoreWindowBudget` (`localStorage["yore.windows.budgetDebug"]="1"`, #1982)
across opening Glyphs, ms of main-thread self time:

| Window | recent total | worst frame | worst slice (kind) | layout | text | paint |
|---|---:|---:|---|---:|---:|---:|
| Glyphs (5,493 nodes) | 970 | 575 | 238 (`update`) | 264.5 | 4.1 | 383 |
| Help (326 nodes) | 102 | 50 | 22 (`update`) | 37.8 | 17.3 | 41 |
| Internals | 72 | 25 | 10 (`update`) | 37 | 3.8 | 24 |
| taskbar (78 nodes) | 43 | 6.6 | 4.1 (`paint`) | 20.2 | 0.3 | 17.7 |

The Glyphs launch is one **625 ms long task** (worst heartbeat gap 617 ms;
idle control: worst gap 17 ms, no long tasks). Layout is ~200 ms of it; the
rest is mostly event dispatch (the kernel's per-event tree search, #2000;
§ 17 has the profile) and the kernel's `update` (building the widget tree
and applying it to the scene, #1973's territory). Moving layout off main
removes the layout third, not the whole stall.

### 2.2 Where layout time goes (per window, flush probe)

| Window | nodes | flushes | worst flush | Yoga incl. text | text | avg / worst passes |
|---|---:|---:|---:|---:|---:|---|
| Glyphs, cold launch | 5,493 | 6 | 169–206 ms | 12–13 ms | 0.2–0.4 ms | 2.17 / 3 |
| Glyphs, hover (warm) | 5,493 | — | 30–41 ms | — | — | — |
| Glyphs, scroll 40 px (`scrollTo`, two flushes) | 5,493 | 2 | 39 ms total | — | — | — |
| Help, cold | 326 | 9 | 15.5 ms | 2.9 ms | 1.5 ms | 1.89 / 3 |
| Settings | 174 | 9 | 6.2 ms | 4.5 ms | 3.5 ms | 2.11 / 4 |
| taskbar | 78 | 86 | 1.9 ms | 2.9 ms (sum) | 1.9 ms (sum) | 1.19 / 2 |

A sweep of 30 hovers over Glyphs, one per frame: worst heartbeat gap 100 ms,
long tasks 100 + 65 ms. Under today's layout every pointer move across a big
window stalls every window.

### 2.3 What a change actually changes

Diffing every `LaidOutNode` before and after (`plainEqual`):

| Change on Glyphs | nodes changed | of which geometry | of which style |
|---|---:|---:|---:|
| hover a tile (5 samples) | 4, 4, 4, 6, 9 | 0 | all |
| scroll the grid 40 px | 5,425 | 5,425 (translation only) | 0 |

### 2.4 The round trip

| Quantity | Value |
|---|---|
| Glyphs scene as a `RenderSnapshot` (JSON) | 2.94 MB |
| … `structuredClone` on main | 33 ms |
| … `postMessage` send cost on main (serialize) | 10.4–10.9 ms |
| … worker realizes it (`new RetainedScene`) | 4 ms |
| full `LaidOutNode` output for 5,493 nodes | 4.31 MB JSON, 38 ms `structuredClone` |
| same output as packed rects only (9 × f64 per node) | 395 KB, 0.18 ms round trip |
| empty-message round trip | 0.03 ms median |
| hover delta from the worker (changed nodes only) | 4–9 nodes, 3.2–7.1 KB |
| hover: request → delta on main | 39–59 ms (worker layout 31–50 ms + 5–9 ms hop) |
| cold layout in the worker (first, JIT-cold) | 180–248 ms |
| **main thread during worker mount + cold layout (3 runs)** | **worst heartbeat gap 17–33 ms, zero long tasks** (sync on main: 169–206 ms layout inside a 625 ms task) |

**Correctness:** the worker's output for all 5,493 nodes was identical
(`plainEqual`, transform included) to main's for the same inputs. The one
mismatch class seen — 4 nodes on the first hover — was motion: main ran the
hover transition through `SkiaWidgetMotion.present`, the prototype used an
identity presenter. § 7.3 moves motion into the worker.

### 2.5 Fonts and worker cost

| Quantity | Value |
|---|---|
| core font bytes (`loadCoreFontAssets`, document families) | 3.73 MB (fetch 27 ms, cached) |
| layout worker ready: CanvasKit + `SkiaText` (fonts) — compiling its own wasm | 48 ms (kit 30, fonts 16) |
| … with the page's compiled module (`kitModule()`, `drawing/kit-module.ts`) | 31 ms (kit 13, fonts 16) |
| layout worker JS heap with Glyphs mounted and laid out (`measureUserAgentSpecificMemory`) | 50.5 MB |
| an existing painter worker, for scale | 18.2 MB |

**A module worker whose graph has a top-level `await` drops messages posted
before that `await` settles.** `vendor/yoga/yoga.mjs` instantiates its wasm
with top-level `await` (`yoga.mjs:135`). The prototype lost every message
posted before its handler was installed; a message posted three seconds later
arrived. `skia-measure-worker.ts` is unaffected (no Yoga in its graph). The
layout worker therefore posts `loaded` once its handler is installed and the
client queues until it sees it (§ 4.1).

## 3. Components

| Module | Thread | Role |
|---|---|---|
| `sdk/platform/renderer/skia-layout-thread.ts` (new) | main | The client: spawns the worker (`createModuleWorker`), the `loaded` handshake, per-window mount / patches / request / dispose, death, the pool (≤ 2 workers). Bun-tested over a real `Worker`. |
| `sdk/platform/renderer/skia-layout-worker.ts` (new) | worker | Per window: replica `RetainedScene`, `SceneLayout`, `SkiaWidgetMotion`, and the output of its last delta with that delta's generation; one `SkiaText` per worker; answers each request with a delta. |
| `sdk/platform/renderer/layout-delta.ts` (new, pure) | both | `diffLaidOut(previous, next)`, and `shiftLaidOut` / `scrollShift`, which place a scroll-free node under its scrolled ancestors (§ 7.1). Headless bun tests. |
| `sdk/platform/renderer/threaded-scene-layout.ts` (new) | main | Implements the read half of `SceneLayout` (`get`, `has`, `size`, `windowBodyViewport`, `lastFlushPasses`) over the last completed output, shifted by the current scroll offsets on read; `flush(scene, environment)` posts a request instead of laying out; the synchronous fallback (§ 8). |
| `skia-renderer.ts` | main | One seam: `SkiaTree.layout` becomes `SceneLayout \| ThreadedSceneLayout`, chosen by the escalation policy; `apply` forwards the normalized batch; `flush` runs post-layout observers when a delta lands. No change to the frame loop (#1985) or window state (#1986). |
| `skia-painter.ts` | main | Skips a subtree whose node has no layout yet (`layout.has(id)` false). |

## 4. What crosses

### 4.1 Main → worker

```ts
type LayoutToWorker =
  | { type: "init"; root: string; fonts: NativeFontAssets; kitModule?: WebAssembly.Module }
  // A window joins: its scene as it is now (one snapshot), and its request.
  | { type: "mount"; window: WidgetId; snapshot: RenderSnapshot }
  // Every batch SkiaWidgetRenderer.apply received for that window, after
  // its own normalization (paper copies), in apply order.
  | { type: "patches"; window: WidgetId; batch: readonly RenderPatch[] }
  // One layout of the window, from the values the flush reads today
  // (SkiaTree.#layoutInputs plus what #flush closes over), and the
  // generation of the layout main holds (§ 4.3).
  | { type: "layout"; window: WidgetId; seq: number; base: number; request: LayoutRequest }
  // The font set changed (a fallback face registered, the monospace stack
  // replaced): the whole NativeFontAssets again, at the new fontRevision.
  | { type: "fonts"; fonts: NativeFontAssets; fontRevision: number }
  | { type: "dispose"; window: WidgetId };

interface LayoutRequest {
  readonly metrics: LayoutMetrics;      // environment.metrics
  readonly typography: TypographyState; // environment.typography
  readonly frame: { active; clientDecorated; geometry?; options?; collapsed;
                    unsaved; maximized; windowPresentation? };
  readonly interaction: readonly [WidgetId, WidgetPaintContext][]; // non-default only
  // No scroll offsets: the worker lays out with every offset at zero (§ 7.1).
  readonly scrollExtents: readonly [WidgetId, { width: number; height: number }][];
  readonly imageSizes: readonly [WidgetId, { width: number; height: number }][];
  readonly motion: { now: number; reduced: boolean; palette: ThemePalette;
                     mode: "light" | "dark" };
}
```

Everything here is already a plain value on main: `#layoutInputs` exists so
that a flush can be skipped by comparing it (`skia-renderer.ts:1294-1325`),
and every closure `#flush` hands `SceneLayout` (`:1425-1520`) reads one of
these maps. `interaction` crosses only for nodes on the hover path, the focus
chain and the pressed set — tens of entries, not thousands.

The patch stream is #1973's: 1–40 patches per batch in steady state, measured
0.02–0.18 ms round trip for 1–100 patches (#1973 § 8.3). A window's first
mount is one snapshot (Glyphs: 10.7 ms to send); after that only batches.

### 4.2 Worker → main

```ts
type LayoutFromWorker =
  | { type: "loaded" }   // handler installed; the client may post (§ 2.5)
  | { type: "ready"; kitMs: number; fontsMs: number }
  | { type: "laid-out"; window: WidgetId; seq: number;
      base: number;                          // the generation this delta applies to
      generation: number;                    // the generation it produces (= seq)
      full: boolean;                         // every node, applies to anything
      changed: readonly LaidOutNode[];       // new or different since `base`
      removed: readonly WidgetId[];          // laid out in `base`, gone now
      viewports: readonly [WidgetId, Rect][];// windowBodyViewport rects that changed
      passes: number; motionActive: boolean; ms: number }
  | { type: "error"; window?: WidgetId; error: string };
```

The delta is computed against **a layout main holds**, named by generation
(§ 4.3): the worker keeps the output of its last delta and that delta's
generation, and sends nodes that differ (`plainEqual`). A hover is 4–9 nodes
(3–7 KB); a cold
mount is every node (4.3 MB for Glyphs — 10–12 ms of transfer on top of the
worker's layout, measured as the difference between round trip and worker
time, and no long task on main).

Rects-only output (395 KB) is not enough: the painter reads each node's
**resolved** `paint` and `layout` (`skia-painter.ts:942-946`), and resolution
is the expensive part (§ 0). The delta carries whole `LaidOutNode`s, and only
the changed ones.

### 4.3 Ordering

- One worker channel per pool member; FIFO per direction. A window's
  `patches` always precede the `layout` that reads them, because main posts
  in the order it applied them.
- **One layout in flight per window, latest wins.** Main posts a request only
  when none is in flight; a request made meanwhile replaces any earlier
  waiting one and is posted when the delta lands. A burst of hovers costs one
  layout plus the latest, not a queue. (Coalescing lives on main because a
  worker cannot see what is queued behind the message it is handling.)
- **Generations make every delta name its baseline.** Main holds a layout of
  generation *g* (0 = nothing). Each request carries `base: g`. The worker
  diffs against its last delta's output only if that delta's generation is
  `base`; otherwise it sends a **full** delta. Main applies a delta only if it
  is full or its `base` equals the generation it holds, then holds
  `generation`. A delta main does not apply is simply dropped; the next
  request names the generation main still holds, which the worker no longer
  has, so it answers in full. Dropping can therefore never leave main and the
  worker disagreeing about a node: the review's sequence (worker sends
  revision 1 with X red; main falls back to its own layout, X blue, and drops
  revision 1; revision 3 reverts X to red) ends with main holding a fallback
  generation the worker never produced, so revision 3 is answered in full and
  X is red on both sides. The protocol test plays exactly that sequence.

## 5. The last completed layout, on main

`ThreadedSceneLayout` is the main-side store. The tree's painter, hit tests,
scroll metrics and resize observers read it exactly as they read
`SceneLayout` today, with two new states:

- **In the scene, not laid out yet** (a node a patch just inserted). `has(id)`
  is false; the painter skips the subtree, hit testing skips it, a `measure`
  falls back (§ 8), a focus request is decided as § 6 says. It appears with
  the next delta — one layout later. Any other read of such a node (`get`)
  takes the synchronous fallback rather than failing: correctness first, and
  the instrument names the caller.
- **Laid out, since removed from the scene.** The delta's `removed` list drops
  it; until then the painter never reaches it because it walks the main scene.

Main therefore paints its current scene through the last layout: text,
images and control state are current, positions are as of the last layout.
`LaidOutNode` already carries the `text`/`styledText` it was laid out with,
so a text edit is drawn in the rect that was measured for it until the new
layout lands — never overflowing a stale rect with unmeasured text.

When a delta lands: apply it, run `#observeSizes()` and `#observeVisibility()`
(`skia-renderer.ts:1552`, `:1587`) on the new output, set `expandedFrame`,
and `target.invalidate()`. Resize samples therefore arrive one layout later
than today. The DOM's `ResizeObserver` is asynchronous in the same way, and
programs already treat `onResize` as an event, not a read.

The window budget (#1969) charges main-side handling — building the request,
posting patches, applying the delta, the observers — as `layout` to the
window; the worker's own time is reported by the instrument (§ 14), not
charged to main.

## 6. Input against a layout that lags

`WidgetHostInputSink` answers inside the browser event, so pointer hit tests
must be synchronous. They run against the last completed layout — the layout
the user is looking at, because paint uses the same one. That is *more*
faithful than today, where a hit test first flushes patches the user has not
seen painted.

- **Hover:** the pointer is hit-tested against the shown layout, the hover
  path updates on main at once (routing, cursor and tooltips use it), and the
  hover *style* arrives with the next delta: 39–59 ms on Glyphs (the worker's
  full style pass, § 13), well under a frame for small windows. Today the same
  hover costs 30–41 ms of main-thread stall instead.
- **Press:** the pressed face is a style and arrives with the delta;
  activation is decided on main against the shown layout.
- **Focus of a laid-out widget:** unchanged. Focus is kernel state on main;
  the renderer's eligibility check (`#eligible` → `#admits`) reads the shown
  layout's resolved `hidden`/`visibility`, as today; the focus ring arrives
  with the delta. Key routing and Tab order (scene order) are unaffected.
- **Focus of a widget with no layout yet** (an escalated window that mounts
  or inserts a field and focuses it at once): today `#focus` decides
  eligibility from layout and then places the text input at the caret
  (`editorCaret` / `richCaret` → coordinate projection), both of which need
  the node laid out. The request is decided now and realized later:
  1. **Eligibility** comes from the authored state of the node and its
     ancestors — the four facts `#admits` reads (`layout.hidden`,
     `paint.visibility`, `semantics.inert`, `control.enabled`) — taken from
     the scene instead of the resolved layout. Resolution can only add a
     `hidden` (frame chrome, a collapsed body); it never reveals an authored
     one, so authored eligibility is never stricter than the eventual layout.
  2. **Logical focus moves at once** and the request is `"confirmed"`, so
     keys typed immediately route to it (the editing session is main's and
     needs no geometry); the text input is activated without a caret rect.
  3. **Realization waits** for the first delta that lays the node out, keyed
     by `(id, focusRevision)`: the caret rect is then sent to the text input.
     If another focus request wins first (the revision moved) or the node
     leaves the scene, the pending realization is dropped.
  4. If that delta shows the node hidden after all (resolution hid it), the
     text input is released (no caret rect, inactive) and the widget keeps
     logical focus, as a focused widget that becomes hidden does today.
  Phase 2 verifies this with an escalated window that focuses a field on its
  first frame and is typed into before its first delta lands.
- **Caret and selection:** editors (`CodeEditor`, `RichTextEditor`, text
  fields) shape and position their caret through their own editing sessions
  over main's `SkiaText`; only their box comes from scene layout. A box that
  moves this frame shows the caret in the old box for one layout.
- **Drags:** a drag in progress moves by pointer deltas on main; its drop
  target is hit-tested against the shown layout.

## 7. Scroll, resize, motion

### 7.1 Scroll never reaches the worker

A scroll changes every descendant's absolute rect (5,425 nodes on Glyphs) and
nothing else (§ 2.3). Sending that through the worker would lag the scroll by
a full layout (31–50 ms on Glyphs) and resend 4 MB, and translating main's
copy while a layout is in flight races that layout's result (the review's
P1: a hover result laid out at scroll 0 lands after a local 40 px scroll and
overwrites the translated node, and nothing ever corrects it).

So the threaded layout is **scroll-free**: the worker lays out with every
scroll offset at zero, and the request carries no offsets. Main stores the
worker's output as is and **places a node on read**: `get(id)` returns the
stored node shifted by `scrollShift(id)` — minus the sum of the current
offsets of its strict scrolling ancestors, exactly how `SceneLayout` places a
child at its parent's position minus the parent's offset
(`scene-layout.ts:1002-1004`) — with the rects and the paint transform moved
by `shiftLaidOut` (the arithmetic `SceneLayout` already uses to move inline
atoms, `:1484-1496`). A shifted node is cached until the offsets or that node
change.

There is nothing to rebase: a result is never in scroll coordinates, so a
scroll before, during or after a layout composes with it the same way. A
scroll costs no request at all; wheel and keyboard scrolling stay
frame-exact. What a scroll *can* change besides position — whether a
scroller shows its bars — does not depend on the offset: `#decideScrollbars`
adds the offset back to each child's position (`:1290-1293`), so it measures
scroll-free content either way. That this is an identity (layout at offset
*o* = layout at zero, shifted) is a bun test over scrolling, nested
scrolling, transformed and inline content, and the verify mode checks it on
real windows.

### 7.2 Resize

A window resize changes `metrics`/`frame.geometry` and posts a request. The
frame and its content follow at the worker's pace: on Glyphs a live resize
shows the previous layout stretched to the new frame for 31–50 ms per step
instead of stalling every window 30–40 ms per step. Maximize, restore and
snap are single requests.

### 7.3 Motion

`SkiaWidgetMotion` (`skia-widget-motion.ts`) is pure: it needs `now`, the
reduced-motion preference, a `ThemePalette` and the colour mode, all values.
It moves into the worker per window; each request carries those four values,
and each delta says `motionActive`. While a window's motion is active the
frame loop requests a layout per frame (as it flushes per frame today at
`skia-renderer.ts:2587`), so transitions animate at the worker's layout rate.
A worker that takes longer than a frame skips intermediate motion frames
rather than queueing them (one request in flight, latest wins, § 4.3).

## 8. Synchronous reads

The renderer calls `tree.flush()` at 36 sites and `layout.get()` at 36; they
fall into three classes.

| Class | Sites | Escalated window |
|---|---|---|
| paint, hit test, cursor, tooltip, outside-press, file-drop targeting, frame chrome hit regions | most | the last completed layout |
| scroll (`scrollTo`, `scroll-into-view`, wheel), `scroll-metrics` | `scrollTo` and its callers | main's store with the local translation (§ 7.1) |
| **program reads**: `measure`, `measure-layout` commands (`skia-renderer.ts:3022-3025`), which back `Widget.measure()`, `measureLayout()`, `sizeToContent`; and `set-body-size`, which iterates layouts (`:3700-3770`) | `command()` | **exact, by a synchronous fallback** whenever the shown layout is not current (below); otherwise the shown layout |

The fallback keeps program-visible semantics exact. A program that flips its
chrome and then calls `sizeToContent` (the documented order,
`.claude/rules/gui-apps.md`) reads a layout that includes its own patches,
as it does today. The escalated tree keeps a **main-thread `SceneLayout`**,
laid out (scroll-free, like the worker) only when an exact read finds the
shown layout not current; its output becomes the shown layout under a new
**fallback generation** the worker never produced, so the in-flight delta is
dropped and the next request is answered in full (§ 4.3). It costs today's
flush, paid only on those reads; a window that never asks never pays it. The
instrument counts them (§ 14), so an app that reads on every frame shows up
as a number.

**"Current" is decided by every layout input, not the scene revision.** The
scene revision misses inputs that change layout without a patch: a host
resize (`metrics.containingWidth` 400 → 600 turns a 50 %-width root from 200
to 300 at an unchanged revision, as the review reproduced), a font
registration, the hover path, frame state, motion time. `SkiaTree.flush`
already reduces all of them to one value, `#layoutInputs`, and runs the
layout only when it changed; every such run builds a request. So the shown
layout is current exactly when **no request is in flight and none is
waiting** after `tree.flush()`: an exact read flushes, and if a request is
outstanding (any input moved since the shown layout's request), it falls back.
The same test rejects nothing else: a delta that lands is always applied when
its base matches (§ 4.3), because it is never older than what main shows.

## 9. Fonts

A worker cannot share a CanvasKit `FontMgr` or `TypefaceFontProvider` with
main: each thread has its own wasm instance. It shares the **bytes**:

- `init` carries the same `NativeFontAssets` `SkiaText` was built from (the
  object `skia-measure-thread.ts` already sends its worker: 3.73 MB of core
  faces, copied once per worker). The worker compiles its own CanvasKit
  (48 ms to ready; the page's compiled module would make it 31 ms, but
  `drawing/kit-module.ts` reads localStorage, which the renderer's import
  graph may not reach — `check-calculator-imports`; § 17).
- **Later registrations are forwarded.** `SkiaText.registerFallbackFont` (the
  CJK and emoji faces the browser host fetches on demand) and
  `replaceFontStacks` (the monospace choice) already bump `fontRevision` and
  rebuild the measure worker (`#resetDeferred`). They also post `fonts` to
  each layout worker; the worker applies the same change to its `SkiaText`
  and re-measures (`invalidateTextMeasurements`), exactly as the main
  `SkiaTree.flush` does when `fontRevision` moves.
- **Missing glyphs are found on main anyway.** Main paints the same text
  with its own `SkiaText`, whose `missingGlyphs` sink fires during paint and
  fetches the fallback face; registering it bumps `fontRevision`, which sends
  the new font set to the workers and relays out. The worker's own sink is a
  no-op.
- Identical bytes and an identical CanvasKit build give identical metrics;
  § 2.4's full-tree comparison is the check, kept as a verify mode (§ 14).

In the worker, text measurement is **exact and synchronous**: there is no
`hasModuleWorkerFactory()` inside a worker, so `SkiaText` runs without #1984's
deferred estimate path. A 118 K-character paragraph blocks the worker for
seconds and the main thread not at all; the window shows its previous layout
(or nothing, if it never had one) until it lands.

## 10. One worker or one per window

| | one shared worker | one per window | **pool of ≤ 2 (chosen)** |
|---|---|---|---|
| memory | ~50 MB | ~50 MB × escalated windows | ≤ ~100 MB |
| a slow window delays another escalated window | yes | no | only beyond two concurrently slow windows |
| ready cost | 31 ms once | 31 ms per window | 31 ms per pool member, lazily |

Escalated windows are rare (heavy ones only), and a worker costs ~50 MB with
a 5,500-node scene mounted (§ 2.5). The pool starts one worker on the first
escalation and a second when a window's request waits behind another
window's layout for more than one frame; a window stays on its worker
(its replica scene lives there). Beyond two, windows share the least-loaded
worker. The 60-second worst case (#1965's unwindowed ROM preview) then delays
at most the windows sharing its worker — never the main thread.

A worker that dies (`onerror`, `onmessageerror`) is terminated; its windows
drop back to synchronous layout on main for the rest of their lives and the
instrument records why. A worker that is merely **slow** is not killed: the
only fallback for its windows is the main thread, which is exactly where
this design keeps a 60-second layout out of. The window keeps showing its
last layout and the instrument shows the request's age.

## 11. Hosts and renderers

- **Browser Skia** (`?renderer=skia`): the only host that offers it. It binds
  `bindModuleWorkerFactory` at boot (`shell/bootstrap-workers.ts`), the same
  condition `SkiaText` uses for its measure worker (`skia-text.ts:56`).
- **Native (Bun FFI, Skia/Metal): synchronous layout stays.** Native text is
  `native.kit`, an FFI binding over the host's one Skia instance
  (`scripts/native/desktop.ts:612`), owned by the main thread. A layout worker
  there would need a second native Skia instance and its own font
  registration through FFI, which no native host provides today (not
  measured here). No module worker factory is bound on native, so the policy
  reads `unavailable` and every window lays out synchronously, as today; the
  instrument says so rather than silently pretending to escalate. Native
  isolation is a follow-up once a native host can run Skia text in a
  worker.
- **DOM renderer:** layout is the browser's own; it cannot be moved. Out of
  scope.
- **Headless:** the worker runs under Bun (`Worker`, as
  `sdk/platform/drawing/surface-host.test.ts` already does), so the client,
  the worker and the delta are bun-tested on real CanvasKit.

## 12. Escalation and lifetime per window

1. **Mount** (`SkiaWidgetRenderer.mount`): sync. If the root snapshot has
   ≥ 1,500 nodes and the policy is `auto` (or the policy is `always`),
   escalate before the first flush.
2. **First slow flush:** after a synchronous `SceneLayout.flush` of ≥ 33 ms,
   escalate. The synchronous output stays as the first completed layout.
3. **Escalate:** post `mount` (the scene as it is now) and the current
   request; switch `tree.layout` to the `ThreadedSceneLayout`, seeded with the
   synchronous output if there is one (so nothing blinks); keep the
   synchronous `SceneLayout` as the § 8 fallback.
4. **Apply:** every batch is applied to the main scene and posted.
5. **Unmount:** `dispose`; the worker drops the replica. An idle pool member
   with no windows terminates after 30 s (the picture worker's rule,
   `.claude/rules/workers.md`).

## 13. The alternative that should also ship: incremental style resolution

§ 2.3 says a hover changes 4–9 nodes and § 2.2 says it costs 30–41 ms,
because `SceneLayout` re-resolves every node's style on every pass while
Yoga itself is already incremental. Re-resolving only nodes whose own state,
parent typography, sibling position or interaction changed would make a hover
a few milliseconds **on main or in the worker**, and would shrink the worker's
hover latency (§ 6) by the same factor. A worker moves 200 ms off the main
thread; it does not make the 200 ms smaller, and the escalated window itself
still shows its new layout 200 ms late.

So: this design's isolation is the guarantee ("no window's layout stalls
another"); incremental style resolution is the cost fix, filed separately.
Two smaller findings belong with it:

- **sucrase down-levels `?.` and `??`** (`transforms: ["typescript"]` without
  `disableESTransforms`, `sdk/platform/transpile.ts` + `sw.js`), and those
  helpers are ~16 % of layout self time. Every supported browser runs the
  native syntax. This is desktop-wide and is not this ticket's change; it is
  reported to the epic.
- The kernel's `update` slice (238 ms on the Glyphs launch) is the larger
  half of that launch stall and is #1973's (the program off main).

## 14. Instrument that ships

`localStorage["yore.skia.layoutThreadDebug"]="1"` → `[skia-layoutThread]`
lines (escalations with the reason, worker ready/death, sync fallbacks with
their caller) and `yoreSkiaLayout.dump()`: one row per window with mode
(`sync`, `thread`, `unavailable`), node count, requests, coalesced, deltas,
median/p95/worst worker layout ms, median/p95 request → delta ms, delta
nodes/bytes, sync fallbacks, main-side ms. `yoreSkiaLayout.verify(true)`
also runs the synchronous layout for each delta and counts mismatching nodes,
for testing equivalence in a real browser.

## 15. Phase 2 plan and how the default is chosen

Implementation PR (`Fixes #1974` only if all of it lands):

1. `layout-delta.ts` with bun tests (diff, shift, removed ids), and the
   scroll identity (§ 7.1) as a `SceneLayout` test.
2. `skia-layout-worker.ts` + `skia-layout-thread.ts`: handshake (a message
   posted before `loaded` must still be handled), mount, patches, requests,
   generations, motion, fonts, death; bun tests over a real `Worker` mounting
   a real scene on real CanvasKit and comparing against a synchronous
   `SceneLayout` node for node.
3. `ThreadedSceneLayout` and the one `SkiaTree` seam; the painter's and hit
   test's `has()` skip; scroll on read; the § 8 fallback with its
   all-inputs currency rule; the § 6 deferred focus. Protocol tests: a
   scroll while a layout is in flight; a fallback, a dropped delta and a
   coalesced reversion (§ 4.3's sequence); a host resize followed by an exact
   read; a focus and typing before the first delta.
4. The policy and the setting; the instrument.
5. Browser verification on `?renderer=skia` with the frame-clock watch:
   Glyphs launch, hover sweep, scroll, resize, its search field focused and
   typed into at launch, and Wrench's designer; the taskbar clock and a
   second window dragging meanwhile. Control: the same script with
   `yore.skia.layoutThread="off"`.

**Default:** `auto` becomes the browser Skia default only if, against the
`off` control on the same script, the escalated window's main-thread worst
gap drops (Glyphs launch: 200 ms of layout should leave the long task), other
windows' frames stop stalling during its hovers and scrolls, verify mode
reports zero mismatches, and no non-escalated window changes (they run the
same synchronous code). If any of those fails, the default stays `off` and
the PR says which.

## 16. Risks

- **Two scenes, one stream.** The replica is only as right as the batches;
  the verify mode and the bun equivalence test are the guard. A batch the
  worker fails to apply kills that window's thread mode (sync fallback), not
  the window.
- **One-layout lag** for hover, focus ring, resize content and newly inserted
  nodes in escalated windows (§ 6–7). Bounded by that window's own layout
  time; § 13 shrinks it.
- **Memory:** ~50 MB per pool member, two at most.
- **Mount cost on main** is the snapshot serialize (Glyphs 10.7 ms) — paid
  once per escalation, inside a launch that already costs far more.
- **Programs that measure every frame** pay the § 8 fallback every frame,
  i.e. today's cost; the instrument names them.
- **Top-level-await module workers drop early messages** (§ 2.5); the
  handshake is mandatory, and a test posts before `loaded` to keep it so.

## 17. As built (Phase 2)

What the implementation changed from the plan above, and what it measured.

- **Reactive escalation is 33 ms, not 16 ms.** One frame would escalate
  ordinary windows on a loaded machine (Help's cold layout is 15.5 ms at a
  load average of 25) and give them a layout's lag for nothing.
- **Only application windows escalate.** Menus, tooltips and the taskbar
  are surfaces that must appear laid out on their first frame.
- **No shared compiled CanvasKit** (§ 9): ready in 43–48 ms per worker.
- **Two more reads use authored state before a first layout**, as § 6's
  eligibility does: `readInputAvailability` (a field's "displayed"), and the
  window open/close effects, which wait for the window's first layout before
  capturing it instead of forcing one (`skia-window-effects.ts`).
- **The picture cache (#1985) is told.** A landed delta bumps the tree's
  layout revision and invalidates through `SkiaTree.invalidate()`, so the
  window's cached raster never outlives its layout; a threaded window with
  no layout yet paints nothing.
- **A settle names its caller** when `yore.skia.layoutThreadDebug` is on. In
  `always` mode the remaining settles at a window's open are its program's own
  `measure` (exact by design, § 8); in `auto` mode a Glyphs launch, hover
  sweep, scroll and search had none.

**A/B on the same script** (HeadlessChrome 155, browser Skia, SwiftShader,
10 cores, dpr 1, load average 11–19; Glyphs, 5,493 nodes; two runs each,
`off` is the control):

| | `off` (sync) | `auto` (threaded) |
|---|---:|---:|
| launch: Glyphs' main-thread `layout` (window budget) | 265–271 ms | 14–16 ms |
| launch: longest task / worst frame gap | 657–696 / 667–700 ms | 359–411 / 400–500 ms (event dispatch, #2000) |
| 30 hovers: main-thread flush time | 938–1,026 ms | 132–138 ms |
| 30 hovers: worst gap / long tasks | 100 ms / 2–3 | 50–67 ms / 0–4 (≤ 54 ms) |
| 10 scroll steps: `scrollTo` time | 336–371 ms | 103–120 ms |
| 10 scroll steps: long tasks | 105–124 ms each | 58–69 ms each (paint) |
| worker layout per request (median / p95) | — | 29–31 / 38–52 ms |
| request → delta (median) | — | 46–51 ms |
| verify mode: nodes differing from a main-thread layout | — | 0 (24 verified deltas) |
| pixels differing after launch (`png-diff.mjs`) | — | 0 |

The remaining launch task is not paint (an earlier draft of this section
said it was; review measured otherwise). A CPU profile of an `auto` launch
puts 267 ms of it in the widget kernel's `#find`, a depth-first search of
the whole widget tree run once per dispatched event (`widget-kernel.ts`).
Glyphs' first layout reports a visibility for each of ~2,500 lazy tiles, so
the burst is quadratic (2,477 × 5,493 nodes); the window budget charges
306 ms of that launch to `event`. The first full paint comes after the
task and takes ~38 ms. That is #2000. The scroll steps' remaining long tasks
are paint (254 ms of self time under the painter across the sweep, none in
dispatch). Neither is layout, and this design moves neither.

**Review fixes (after #1998's first review).** An exact read now reaches a
threaded layout even when the tree's own inputs are unchanged since the
request was posted (`wantsSettle`). The worker measures with its current
`SkiaText` after a font change, not the one `init` made and `fonts`
disposed. A shown fallback is stale once the main thread's deferred text
measurement (#1984) lands, so the next flush asks the worker again. A worker
that dies makes the tree flush again (`relayout`), and that flush lays out on
main. Each has a regression test that fails without its fix.

