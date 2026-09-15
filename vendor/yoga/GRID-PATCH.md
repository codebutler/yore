# Fixed minimum grid tracks

The grid proposal's intrinsic sizing pass grew every flexible track's base size
from item content, including tracks whose minimum was fixed. Consequently,
`repeat(4, minmax(0, 1fr))` could produce unequal columns after a large label moved
between columns. The toolkit's DOM backend uses precisely this track definition.

The readable `current-grid.patch` restricts this intrinsic contribution pass to
flexible tracks with intrinsic minimum sizing functions. Fixed minima retain their
initialized base size; normal flexible sizing still distributes available space.
This follows CSS Grid Level 1 §11.5 steps 3–4:
https://www.w3.org/TR/css-grid-1/#algo-spanning-flex-items

Rebuild using `bash vendor/yoga/build.sh [cached-upstream-source.tar.gz]`.
The correction is C++ compiled into WASM, so a JS wrapper or bun binary patch
cannot repair the artifact. Never edit `yoga.mjs` directly.

The build's `scripts/renderer/check-yoga-grid.mjs` checks measured content in both
`1fr` and `minmax(0, 1fr)` columns, including reordering. The real Skia regression
`sdk/platform/renderer/skia-grid.test.ts` additionally checks nested flex/grid,
a span crossing a row boundary, unequal intrinsic row heights, resizing, text
changes, reordering, and retained scene identity. After this correction all 718
current/proposal upstream tests still pass (25,360 assertions).

## Grid end alignment aliases

The proposal handled `Align::End`/`Justify::End`, but treated `FlexEnd` as start
for grid content and ignored it for grid items. Our semantic end alignment maps
to the flex-compatible values used by the DOM lowering. CSS Box Alignment
specifies that flex-end behaves as end outside flex layout:
https://www.w3.org/TR/css-align-3/#valdef-self-position-flex-end

The source patch handles both enum values in grid track and item positioning.
The build probe checks both aliases, inherited item alignment and self overrides,
with positive and negative available space. The real Skia fixture checks track
centering/distribution, end alignment, self override, and clearing retained
alignment state. All 718 upstream tests still pass after rebuilding.

## Native single-track auto-fill columns

The toolkit's two repeat forms now lower through `setGridAutoFillColumns`:
`repeat(auto-fill, Npx)` and `repeat(auto-fill, minmax(Npx, 1fr))`. The C++ grid
algorithm resolves the repeated explicit track list from the current content-box
constraints before native placement. It neither inserts semantic wrapper rows
nor mutates the authored template during layout. Repetition handles definite
width/max-width, minimum-only constraints, indefinite width, padding/borders and
gaps, with at least one track. A 1px counting floor prevents zero-width division;
the engine caps repetitions at 10,000 tracks. The JS binding rejects negative or
non-finite widths; `null` disables repetition. This is the toolkit's closed
single-track API, not a claim of arbitrary CSS repeat lists or auto-fit support.

The source adds lazy grid-style fields, an exported C setter, typed JS binding,
and passes the resolved explicit track count/list through placement and sizing.
Both modes use the existing native track sizing and placement algorithms.

The build probe verifies width/max/min/indefinite constraints. The real Skia tests
verify resize, overflow below the minimum, retained empty tracks, reset to a fixed
column count, and all child rectangles against captured DOM widget geometry at
300, 200 and 70px. The reference is
`scripts/renderer/fixtures/grid-autofill-dom.json`. All 718 upstream cases passed
after this engine extension.

## Max-content grid tracks

The engine now recognizes max-content track minima/maxima, sizes non-spanning
items from their max-content contribution, and performs the max-content minimum
phase for spanning items. Unlike auto tracks, these tracks neither stretch to
consume spare space nor shrink below their content contribution when an item has
`min-width: 0`. Existing fixed-track and flexible-track behavior is retained.

`enums.py` is the enum source of truth. The build runs the upstream generator
before compiling C++ and bundling TypeScript, so `GridTrackType.MaxContent` has
matching C and JS values. The adapter exposes the existing semantic max-content
length for row/column tracks and the max-content automatic-row keyword.

Probes check a measured 180px item in 100px and 300px containers, both spanning
and non-spanning. A real Skia text fixture checks content mutation, resize,
overflow, adjacent fractional sizing and resetting the template, including
geometry against real DOM widgets with the same VT323 face. All 718 upstream
layout cases still pass.

Min-content is not implemented by this change: the proposal's
`minContentContribution` explicitly approximates it with max-content measurement.
It must gain genuine minimum-content measurement before exposing that keyword;
this patch does not disguise the approximation as support.

## Min-content automatic rows

Min-content now has a distinct generated grid-track/unit value. Row sizing uses
the min-content minimum/maximum phases, including the content-based minimum
phase for spanning items. Contributions are measured at the resolved inline
width, so wrapping affects block size. Spare height does not stretch these rows.
This implements the toolkit's `gridAutoRows("min-content")` API.

For ordinary block content the intrinsic block contribution is the laid-out
height, rather than the longest-word inline width; see
https://www.w3.org/TR/css-sizing-3/#min-content-block-size . The real text fixture
and DOM comparison verify 40px at 48px width and 20px at 100px width inside a
120px-high container. Native probes include row spans and explicit zero minima.

Minimum-inline measurement is still incomplete in the proposal engine. The JS
bindings explicitly reject min-content in column tracks (including minmax bounds)
until that intent can be propagated through nested layout. This also remains a
limitation for broader intrinsic inline contribution conformance; row support is
not a claim that every min-content contribution in the engine is now correct.

## Column subgrid intrinsic rows

Column-subgrid hosts measured for a parent's intrinsic row now receive addressed
borrowed-column geometry during the measurement pass. This keeps auto-placed
children on inherited columns, including nested subgrids, and lets measured
content reflow when parent track widths change. The same path preserves
aspect-ratio hosts and percentage block edges.

Intrinsic grid dimensions now bound the border-box track total before storing
the content-box size. Previously `boundAxis()` applied the padding floor to the
track sum and the final dimension then added that padding again; a 20px track
with 20px padding measured 80px instead of 60px on both axes.

Native regressions cover fixed-height and measured children, width changes,
nested subgrids, aspect ratio, percentage padding, and ordinary grid padding.
The generated-WASM probe covers the exported subgrid method, intrinsic height,
reflow, reset, and ordinary padding.

## Empty explicit grids

The generic leaf-node shortcut no longer bypasses grid layout for a container
with no layout children. Its authored tracks, gaps, padding, and borders
therefore contribute through the normal grid algorithm, including after the
last child is removed. Leaf flex nodes continue to use the shortcut.

Native regressions cover fixed and fixed-bound minmax tracks, expanded repeat
tracks, gaps, padding, child removal, display-none and display-contents
children, a grid without authored tracks, and an ordinary empty flex control.
The generated-WASM probe covers empty fixed tracks and recalculation after
removing the only child.
