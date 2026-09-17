`calculator-dom.json` records the production DOM calculator's relative geometry
at a 1280×633 browser viewport, scale 1, with bundled fonts ready. It was captured
on 2026-09-06 from the current calculator view after explicit body styling; the
frame is 202×290.296875. Color scheme does not change these bounds.

To refresh, start the repository server and use `bunx agent-browser` to open it
with `?user=renderer-audit&saver=0&welcome=0`, launch Calc, and wait for its mounted
controls and fonts. Capture using the same browser driver:

```
bun scripts/renderer/capture-calculator-geometry.mjs <session> /tmp/calculator-dom.json
bun scripts/renderer/compare-calculator-geometry.mjs /tmp/calculator-dom.json /tmp/yore-calc/result.json
```

Review changed geometry against the production app before replacing the fixture.
The comparator enforces a one-logical-pixel maximum difference, all 19 keys,
containment within the body and non-overlap. This fixture covers frame, display
and keys; it does not certify title-label inline boxes or text rasterization.
PNG evidence stays in temporary directories, not here.

## Responsive grid geometry

`grid-autofill-dom.json` was captured from actual `Grid`/`Column` widgets mounted
with `DomWidgetRenderer` on the working tree after native auto-fill integration.
It records five 10px-high columns, parent padding/gap 10px, at widths 300, 200 and
70px for `gridAutoFill(80)` and `gridAutoColumns(80)`. The browser session was
`pc-18f9c6ef70b0`, viewport 1280×633, scale 1. The fixture is geometry-only;
the temporary DOM screenshot used dark theme and the Skia captures used light.

To recapture, mount those trees into isolated browser host elements, set each
width and flush, then subtract the grid element's bounding-rect origin from its
children's rects. The DOM renderer inserts a style element before the grid:
measure the mounted grid, not the host's first child. Use the repository's
agent-browser driver. Require five child rectangles per size; an empty result
is not valid evidence. `skia-grid.test.ts` compares every rectangle component
with a maximum one-logical-pixel difference.

Temporary reviewed captures: `/private/tmp/yore-grid-dom.png`,
`/private/tmp/yore-grid-skia-fixed.png`, `/private/tmp/yore-grid-skia-flexible.png`.
These files are not committed and are not required to run the regression test.

## Max-content grid geometry

`grid-max-content-dom.json` records actual DOM `Grid`/`Label`/`Column` widgets:
300/200/40px container widths, 100px height, 10px gap, columns `max-content 1fr`,
max-content automatic rows, a 20px VT323 label with line-height 1 and min-width 0,
and a 10px-high adjacent column with min-width 0. The host explicitly sets
VT323, 14px inherited size and zero letter spacing to match the CPU environment.
The two content states are `Name` and `Longer name`. Font readiness is awaited.

Capture with agent-browser by mounting these widgets through DomWidgetRenderer,
flushing width/text updates and recording child rectangles relative to the grid.
As above, skip the style node inserted before the mounted grid. The first probe
inherited the desktop's different default typography and was discarded; this
fixture uses the explicitly matched font. The real Skia fixture compares all
32 geometry components with a one-logical-pixel tolerance.
