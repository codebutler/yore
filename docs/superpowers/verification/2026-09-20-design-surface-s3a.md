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
- Flag ON, selection cleared: the PNG helper reports zero differences at its
  default tolerance, but strict decoded-pixel comparison finds small color
  shifts: 52,037 pixels on the card layer and 52,467 on the background layer,
  with a maximum channel delta of 5/255. Their bounds span the 900×640 window;
  the cause is not established. No geometry or content discrepancy was visible
  in the inspected images. These captures are not pixel-identical. The selected
  state has eight 8×8 handles rather than one; the composed dashed border uses
  a slightly different extent from the old CSS outline. These are the complete
  observed differences for this fixture.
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

## Performance stop condition

30 alternating switches between two 50-text-object cards; discard the first
five. Time starts immediately before `gotoCard`, includes the retained
microtask flush, and ends after forcing layout of the visible objects. Each
sample is separated by two animation frames. Same viewport, document geometry,
and normal browser flags. Reference is S1 (the one authorized reference tree).

| Case | Median | p90 |
| --- | ---: | ---: |
| S1 reference | 1.465 ms | 1.595 ms |
| New composition, initial implementation | 49.880 ms | 52.510 ms |
| New composition, duplicate object realization removed | 47.520 ms | 49.090 ms |
| New composition, same object ids/content across both cards | 52.985 ms | 57.925 ms |

The final row deliberately exercises retained item identity. Unit tests also
assert factory retention across unchanged item updates. Retention alone does
not resolve the measured regression. This fails the note's §6.2 stop
condition. No geometry-overlay fallback, renderer pump, public-contract
widening, or default flip was introduced. The branch is a draft, not S3a-ready.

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
  const vfs = await import('/js/vfs/index.ts');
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
  const app = await (await import('/js/app-registry.ts')).loadAppModule('slide');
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
This is pre-existing on S1 and blocks the note's compositor exit criterion;
no pump or per-app compositor branch was added.

## Deferred and unavailable checks

Text editing, format-bar placement, Delete/undo/redo and arrow-nudge integration
are deferred to S3b by the recorded boundary correction. Collaboration peers,
PDF raster parity, HiDPI and a light-theme matrix were not exercised in this
S3a run. Paint coverage here is brush plus eraser on both layers, not all seven
tools. Full browser screenshots remain in `/tmp/s3a/`; no R2 credentials were
available, and no PR-verification PNG is committed.

## Gates and cleanup

`bun run lint`, `bun run format:check`, and `bun run typecheck` pass.
An earlier full `bun test` run passed 3,520 tests. After adding three more
contract tests, the final full run passed 3,522 and failed one; the retry
passed 3,521 and failed two. Both failures are timeouts in existing tests:

- Migration idempotence exceeds its explicit 15-second timeout (29.5 seconds
  in the retry). A focused run also times out at 35.3 seconds; no assertion
  mismatch was reported.
- The renderer-import category check exceeds its 5-second timeout in the
  retry. Its file passes all five tests when run alone (4.07 seconds total).

The test gate is not green. No unrelated timeout was changed. Both servers
and browser sessions were stopped, and the single reference worktree was
removed.
