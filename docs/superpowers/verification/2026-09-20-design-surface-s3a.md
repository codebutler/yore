# S3a verification

Reference: `origin/wrench-i14-s1-slide-extract` (`95b7b4c96`). One reference
worktree, Python development servers on ports 8014/8015, separate agent-browser
sessions, deterministic 640×400 two-layer document with plain/rich text,
button, image, rectangle, ellipse and line on each layer. Window 900×640,
viewport 1280×900. Fonts awaited, animation/caret frozen, other windows hidden,
window opacity asserted to be 1; captured PNGs inspected.

## Browser-driver capability gap

The pinned agent-browser 0.36.0 does not propagate held modifiers into its
mouse commands in this environment. Reproduction:

```
bunx agent-browser --session pc-s3a keydown Shift
bunx agent-browser --session pc-s3a mouse move 260 250
bunx agent-browser --session pc-s3a mouse down
bunx agent-browser --session pc-s3a mouse up
bunx agent-browser --session pc-s3a keyup Shift
```

A temporary `onPointerEvent` observer on the capture widget recorded
`modifiers: { shift:false, alt:false, ctrl:false, meta:false }` on pointerdown.
The recording-renderer Shift-selection test passes. Per CLAUDE.md's explicit
capability-gap exception, only the combined Shift/Alt mouse probes use a
small temporary Playwright connection to the existing agent-browser CDP
session. All navigation, inspection, other input and screenshots use
agent-browser. The CLI also rejects fractional mouse coordinates; the harness
uses consistent integer truncation. CSS `dblclick` does not locate objects
inside the application shadow root; the flag-off text-edit screenshot uses
shadow traversal and a dispatched double-click. No flag-on text editing is
claimed.

## Ordinary browser results

- Flag OFF: author, selected, text-edit, paint, Play and Present PNGs are
  byte-for-byte identical to S1. `scripts/visual/png-diff.mjs` reports zero
  changes across all six. Screenshots were opened and read.
- Flag ON, selection cleared: **strictly pixel-identical to S1** (0 differing
  decoded pixels inside the window; author, paint and Play scenes) once both
  sessions share a viewport. The earlier report of 52,037 / 52,467 pixels
  shifted by at most 5/255 was a harness artifact, see "Colour shift" below.
  The selected state has eight 8x8 handles rather than one, and the composed
  dashed border uses a slightly different extent from the old CSS outline.
  These are the complete observed differences.
- All seven variants on both layers: real click selection, movement and all
  eight handles passed (112 handle drags). Marquee passed on both layers.
- Shift multi-select, group movement, grid-10 snapping and Alt bypass passed
  on both layers; only the combined modifier/mouse inputs used the documented
  fallback above.
- Brush and opaque-white eraser strokes landed on the active paint canvas on
  both layers. Pixel probes read red and white respectively; screenshots show
  paint interleaving with object content correctly in ordinary DOM rendering.
- A real retained Button and Input were mounted as a generic test fixture:
  clicks and twelve successive Tab presses could not enter the inert content;
  `interact` enabled only the Button and pointer mode restored inertness.
- Flag-on Delete, Backspace, arrows and undo/redo keys left the document
  unchanged, as explicitly deferred to S3b. Text edit is not wired in this step.

## Performance (section 6.2)

30 alternating switches between two 50-text-object cards (and two 3-object
cards); first five discarded; time from just before the scripting `next` /
`previous` verb, through the retained microtask flush, to a forced layout read;
two animation frames between samples; both sessions 1280x900, instrumentation
OFF for the headline numbers. Chromium headless, dpr 1, Apple Silicon host.

| Case | 50 objects median / p90 | 3 objects median / p90 |
| --- | ---: | ---: |
| S1 reference | 1.15 / 1.25 ms | 0.60 / 0.69 ms |
| Flag ON, before the fix | 45.03 / 48.11 ms | 1.56 / 1.77 ms |
| Flag ON, after the fix | **4.91 / 5.64 ms** | **1.21 / 1.43 ms** |

Phase table, one 50-object switch, `localStorage["yore.designSurface.perfDebug"]="1"`
(left in tree; logs one `[design-surface]` JSON line per author update):

| Phase | Before (calls, ms) | After (calls, ms) |
| --- | ---: | ---: |
| `slider-membership-flush` | 154, 40.83 | 0 |
| `renderer-apply` | 155, 40.87 | 1, 1.58 |
| `retire` (wrapper disposal) | 51, 23.93 | 51, 0.87 |
| `attach` (`replaceChildren`) | 1, 19.18 | 1, 0.54 |
| `content-factory` (per-item reactive roots) | 51, 0.22 | 51, 0.19 |
| `inert-policy` | 104, 0.21 | 104, 0.11 |
| `inert-native` | 1430, 0.37 | 53, 0.02 |
| `overlay` | 3, 0.005 | 3, 0.01 |
| `reconcile` (whole effect) | 1, 43.67 | 1, 1.84 |
| `flush` (settle) | 1, 0.18 | 1, 1.59 |
| `layout` (one forced read) | 1, 0.95 | 1, 0.85 |
| `total` | 45.00 | 4.47 |

Answers: layout is forced **once** per switch (no per-child geometry read;
`visibility-layout` never fired). `inert` is a property write per wrapper, not
a subtree walk (0.02 ms native). Per-item reactive roots cost 0.2 ms for 51.
The cost was `WidgetNode.#queueChildren -> MountedRoot.updateSliderMembership()
-> flush()`: whenever the mounted root held any Slider (Slide's paint-size
slider), every child insertion or removal anywhere in the window forced a
synchronous renderer flush - 154 per switch, each realizing a half-rebuilt
child list. The fix (`sdk/gui/widget-kernel.ts`) skips the admission barrier
when the slider set is unchanged, which is exactly when `#syncSliders` would
be a no-op. `slider.test.ts` pins both halves: 50 sibling insertions produce
no renderer batch; a newly inserted Slider is still admitted synchronously.
The change touches nothing in focus/Tab routing.

The residual (4.9 vs 1.15 ms; 1.2 vs 0.6 ms) is per-widget kernel work for
real retained children: 51 disposals, 51 mounts, one renderer apply of 50
subtrees. It meets the single-digit target set for this step; it does not meet
the design note's literal "not slower than main". Options if that bar is
wanted: keep off-card wrappers alive keyed by id so a revisit reattaches
(memory and disposal-semantics cost), or micro-optimise disposal/snapshot in
the kernel.

## Colour shift (cause: harness, not the widget)

The desktop draws `#vignette`: a fixed, viewport-sized
`radial-gradient(transparent 60%, rgba(0,0,0,.07))` at z-index 1800, above
every window. The earlier run's reference session had a 1280x577 viewport and
the flag-ON session 1280x900, so the same window rectangle sat under a
different part of the gradient. Evidence, S1 reference alone: 900 vs 577
shifts 164,104 pixels, deltas clustered at 1-2 and 5-6; with `#vignette`
hidden only the band the taskbar occludes (y >= 549) differs. With matched
viewports, three fixtures (text-only; six object variants on both layers;
overlapping objects) diff 0 strict between flag ON and S1. Harness rule:
assert `innerWidth`/`innerHeight` equal on both sessions before shooting.
(The header's "viewport 1280x900" was true of only one of the two sessions.)

## Hit-test rule

`DesignSurface` picks the topmost item with `selectable !== false` under the
pointer; locked items still occlude; only non-selectable items fall through
(unit test "topmost selectable content wins..."). Real-mouse comparison:

- Card layer, three overlapping objects (two card, one background beneath):
  flag ON and S1 select the same topmost card object at both probe points.
- Background layer: flag ON selects the background object, directly and
  through dimmed card objects above it. **S1 selects nothing at all** - its
  inactive card-layer paint canvas (`canvas.slide-paint[data-layer=card]`)
  covers the card and is the event target for every click, so S1 cannot
  click-select background objects. Where an inactive object does receive the
  click S1 clears selection (`slide-surface.ts` pointerdown); S3a clicks
  through. This is a deliberate divergence, only for non-selectable items.

## Re-verification after the kernel fix

Flag OFF vs S1, final tree, matched 1280x900 viewports: author, selected, paint
(real stroke), Play, text-edit and Present screenshots are all byte-identical
(`cmp`), PNGs read. Text-edit is entered with a dispatched `dblclick` on both
revisions: on S1 a REAL double-click (CDP `clickCount: 2`) never opens the
editor or the shape dialog, because the pointer-down rerender replaces the
node before Chromium delivers `dblclick` (the bug noted in PR #1012). Flag ON: move (+50,+50), south-east resize
(+30,+30), marquee (two hits), background-layer select and move, pencil
strokes on both layers landing on the correct canvas (pixel counts), and a
real drag of the paint-size Slider (1 -> 9) all pass with zero page errors.

## CanvasDrawElement stop condition

Chromium 153, launched with `--no-sandbox,--enable-features=CanvasDrawElement`.
Reduced the document to one text object and the two empty full-card paint
canvases. Both the S1 reference and flag-on path show wallpaper through an
empty artboard. The text node has nonzero geometry and its intended text.
Real mouse selection succeeds; flag-on selection becomes `["one"]`. Thus
capture hits pass, but interleaved DOM content does not survive composition.
Both sessions report zero page errors. No shape dialog crash was encountered.

Minimal reproduction after waiting for `#yore-taskbar`, executed with
`bunx agent-browser --session <session> eval --stdin`:

```js
(async () => {
  const vfs = await import('/sdk/system/files.ts');
  await vfs.write('/Home/S3a compositor repro.slide', {
    type: 'slide', creator: 'slide', body: JSON.stringify({
      version: 2, width: 640, height: 400, current: 0,
      backgrounds: [{ id: 'bg', objects: [] }],
      cards: [{ id: 'card', bgId: 'bg', objects: [{
        id: 'one', kind: 'text', x: 20, y: 35, w: 240, h: 45,
        content: 'This text should paint'
      }] }]
    })
  });
  const app = await (await import('/sdk/system/apps.ts')).loadAppModule('slide');
  await app.openFile({ path: '/Home/S3a compositor repro.slide' });
})()
```

Enable `localStorage['yore.slide.designSurface']='1'` before opening the new
window to compare the new composition. The reference does not need that flag.
The same document paints normally without CanvasDrawElement.

Source evidence: `sdk/platform/compositor.ts`, `paintWindowHost` first calls
`drawChild`, then `paintDescendantCanvases`. The latter collects canvas boxes,
clears every box, and blits only their bitmaps. With transparent full-card
canvases, that removes the DOM objects already painted inside their boxes.
This is pre-existing on S1. Ruling (design note addendum): S3a's criterion is
"no worse than S1", which holds, so this does not block S3a; no pump or
per-app compositor branch was added.

## Deferred and unavailable checks

Text editing, format-bar placement, Delete/undo/redo and arrow-nudge integration
are deferred to S3b by the recorded boundary correction. Collaboration peers,
PDF raster parity, HiDPI and a light-theme matrix were not exercised in this
S3a run. Paint coverage here is brush plus eraser on both layers, not all seven
tools. Full browser screenshots remain in `/tmp/s3a/`; no R2 credentials were
available, and no PR-verification PNG is committed.

## Gates and cleanup

Final run after the kernel fix: `bun run lint`, `bun run format:check` and
`bun run typecheck` pass. `bun test` is not green: 3,524 pass, 1 fail, and the
command exits non-zero. The failure is the migration idempotence test exceeding
its explicit 15-second timeout (30.0 s here). That timeout, and the
renderer-import category check's 5-second timeout, are pre-existing on `main`
and load-sensitive. That history explains the failure; it does not change the
gate result. No unrelated timeout was changed.

Earlier runs on this branch: 3,520 pass; then 3,522 pass with the migration
timeout; a retry passed 3,521 with both known timeouts.

Both development servers and both agent-browser sessions were stopped and the
single reference worktree removed. Screenshots stayed in temporary storage;
none is committed.
