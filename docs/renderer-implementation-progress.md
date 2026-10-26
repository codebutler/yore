# Renderer implementation progress

The full scope remains `headless-calculator-renderer-plan.md`. No milestone is
complete yet.

## Compiler gate foundation

App and program no-DOM wrappers now reject missing compilers, abnormal exits,
signals, and failures without TypeScript diagnostics before filtering by source
ownership. App source scanning also rejects failed ripgrep/git execution.

Verification: three compiler-result regression tests pass (11 assertions); both
real filtered compiler gates pass. Targeted lint passes, including the additional source-scan guards. Existing dependency diagnostic filtering remains and must be
replaced by the strict calculator slice and subsequent boundary migrations.

## Current Yoga investigation

Read-only upstream API/download checks on 2026-09-06:

- npm `yoga-layout/latest`: 3.2.1.
- Upstream main API revision: `983008479dc44b64503071c9ee8d76c6704ff309`.
  Downloaded main source contains grid style APIs but no grid layout dispatch in
  `yoga/algorithm/CalculateLayout.cpp` or grid setters in `wrapAssembly.ts`.
- [Grid PR 1865](https://github.com/react/yoga/pull/1865) is open and unmerged,
  head `e97b4fd5ccd7df2ba30dc6211fb3bd7bf06d4294`. Its source contains grid JS
  setters and the grid algorithm. This is a candidate for inspection, not a
  selected or validated dependency. No binaries from v2 have been adopted.

The current grid proposal builds with installed Emscripten 6.0.9 after changing
its source CMake TEXTDECODER setting from 0 to 1. Use an absolute physical
EM_CACHE path (`/private/tmp/...`) to avoid the toolchain's symlink-relative cache
path failure. Its resulting WASM passes `scripts/renderer/check-yoga-grid.mjs`:
equal tracks, span wrapping, unequal intrinsic rows, nested flex/grid, resize,
reorder, and padding. This is still a candidate probe, not the chosen dependency.

The initial wholesale merge exposed changes to grid style storage and JS bindings.
Integration is now complete for the proposed algorithm on current main: the
four grid algorithm files plus dispatch, current C API grid setters, explicit
Node/Config disposal, and build compatibility changes are preserved as a
readable patch in `vendor/yoga/current-grid.patch`. No embind or old style storage
was restored. Source baseline remains the exact current upstream revision above.

`vendor/yoga/build.sh` rebuilt successfully from a SHA-256-verified clean source
archive. It generates the self-contained WASM/ESM bundle, declarations, license,
and artifact manifest. The vendored artifact passes the grid smoke test.

`bun scripts/renderer/check-yoga-upstream.mjs <current checkout> <proposal checkout>`
replays upstream fixtures through an explicit module re-export of the vendored
bundle: 718 pass, 0 fail, 25,360 assertions (543 current layout tests plus 175
grid proposal tests). Only the old grid fixture teardown method names are
adapted; layout assertions are unchanged. The checker copies inputs to scratch
and does not modify upstream checkouts. Grid justification setters were added
after this broader suite identified missing bindings. Full CSS grid conformance
is not implied: toolkit subgrid/auto-fill and broader input contracts remain.

## Strict calculator graph

`tsconfig.calc.nodom.json` compiles the production `mountCalc` entry and all its
transitive dependencies without diagnostic filtering. It passes and is included
in `scripts/typecheck.mjs`. This proves type independence for that slice, not
behavioral renderer independence.

## CanvasKit 0.42.0

Vendored the current release's unmodified loader, matching WASM, license, and
official declarations. `vendor/canvaskit/fetch.mjs` verifies npm SHA-512 and emits
artifact hashes/provenance. It accepts a cached tarball for reproducible offline
refresh. The upstream release does not expose wasmBinary/instantiateWasm hooks;
its supported locateFile initialization works in Bun. A browser-targeted Bun
bundle stubs Node filesystem imports and fails under Bun, so do not use that
bundle as the CPU loader or claim a common loader has been verified.

`bun scripts/renderer/check-canvaskit.mjs /tmp/yore-canvaskit-verified.png` passes
with the real application VT323 WOFF2, all required calculator glyphs, 815 visible
text pixels, and a 2,257-byte PNG. The PNG was visually inspected. No browser
or globals shim is involved. This is a dependency smoke test, not Calc rendering.

Next: establish shared recipes and the retained renderer using the verified
current dependencies. Remaining milestones
and all real calculator rendering/input acceptance criteria are outstanding.

## Shared button defaults

`widget-defaults.ts` now defines button layout, typography, colors, interaction
refinements, and disabled defaults. DOM recipe CSS is generated from those values;
the semantic resolver preserves CSS precedence (authored base over recipe states,
authored refinements over base, selected over hover/press). Six behavioral tests
cover default sizing, clearing/zero overrides, precedence, disabled/focus behavior,
and immutability. The module is included in the strict calculator compile.

Browser verification against unchanged HEAD `b5f13660e` used agent-browser and
real `loadAppModule("calc").show()` startup. All 19 keys have identical computed
styles and rectangles. The complete calculator region has zero changed RGBA
pixels in the before/after captures; both PNGs were visually inspected. Real
button clicks for `1 + 2 =` show `3`. Captures are in `/tmp/yore-calc-defaults-*.png`.
No screenshots were committed. Typecheck, lint, and formatting gates pass.

The browser driver session is `pc-18f9c6ef70b0`; local development servers serve
the worktree on 8000 and `/tmp/yore-calculator-reference` on 8001. These are
verification infrastructure only. Other recipes, explicit Window body migration,
retained Yoga layout/Skia paint, and the browser-free Calc CLI remain to implement.

## Retained layout and text components

`yoga-layout.ts` maps typed geometry into private, retained Yoga nodes. It supports
explicit tracks/spans, spacing, border-box dimensions, alignment, intrinsic text
measurements, owner transfer, reordering, and deterministic teardown. Calculated
lengths take explicit containing-block, viewport, font, and safe-area metrics.
Span/style removal resets native state rather than leaving stale geometry.
Subgrid, auto-fill, intrinsic keyword auto rows, and stack layout currently throw
explicit errors; their implementation remains required by later milestones.

`skia-text.ts` owns registered faces and cached fonts. Single-line measurement and
painting share glyph IDs, advances, letter spacing, synthetic bold, and baseline
placement. Missing fonts/glyphs and unresolved font sizes fail explicitly.
Multiline shaping/layout remains to implement. CanvasKit objects stay in the
platform renderer; no app receives a native drawing context.

Seven real-engine tests pass (807 assertions), covering typed widget grids,
updates/removal/reorder, measured text invalidation, ownership, logical lengths,
and actual Skia pixels inside measured line bounds. Both modules pass the strict
calculator no-DOM compile and normal TypeScript compilation; targeted lint passes.
These are components, not a completed SkiaWidgetRenderer. Scene snapshots/patches,
paint traversal, frame commands, input, and the actual calculator CLI remain next.

## Retained scene and first calculator image

`retained-scene.ts` now owns snapshot/patch state, stable identities, owner
transfer, release, disposal, and attached traversal. `scene-layout.ts` connects
those identities to the retained Yoga boxes, resolves typography and calculated
lengths against parent content boxes, and detects layouts that do not converge.
`skia-painter.ts` traverses the committed scene to paint fills, borders, gradients,
text, clipping, opacity, and outlines with a host-supplied palette. Unsupported
paint capabilities still fail explicitly and need subsequent implementation.

The actual `mountCalc` view was constructed headlessly using RecordingRenderer
for its boot commands, then rendered through the new scene/layout/painter. The
visually inspected diagnostic image is `/tmp/yore-calc-scene-probe.png`, with
layout/state in the adjacent JSON. This is evidence of real app-tree rendering,
not a supported CLI or completed renderer: commands/input still use the recording
boot seam, and frame defaults are incomplete. The palette is currently supplied
by the temporary host; theme capability extraction remains outstanding.

This render exposed native button text centering and root-to-body layout debt.
Center alignment is now a shared button default. Calc now authors padding, gap,
and width on its semantic body; DOM initial realization also applies body state
to the same content target as patches. The existing DOM calculator remains
pixel-identical to the unchanged reference across its entire frame/content
region (`/tmp/yore-calc-body-after.png`). Both images were visually inspected.

Eight scene/layout/paint tests pass (398 assertions), including real Skia pixel
changes under a content patch. All new modules are included in the strict
calculator no-DOM graph. The next implementation step is the concrete
SkiaWidgetRenderer command/input adapter, shared frame defaults, and the actual
browser-free calculator CLI with scenarios.

## Concrete calculator renderer and input

`SkiaWidgetRenderer` now mounts the production calculator tree directly, handles
snapshot patches, measurement, focus, window keymaps, pointer hit testing, and
semantic frame intents. The recording renderer is no longer involved in this
execution path. `bun run render:calc -- --out /tmp/yore-calc` writes initial/result
PNGs and scene geometry/input traces to JSON. The arithmetic scenario clicks
`1 + 2 =` using coordinates and verifies `3`; `--scenario keyboard --scale 2`
uses the real window keymap for `7 * 8 Enter` and verifies `56`. Both raster
outputs have been visually inspected: display, 19 buttons, spanning zero key,
title and three frame controls are present. Frame borders/background/shadow are
still incomplete, and the host currently supplies an explicit light palette.

Input eligibility now checks attached ancestry, ancestor visibility/enabled state,
and overflow bounds, rather than only the leaf. Hiding/collapsing, disabling, or
releasing content clears stale focus and pending presses. Four actual calculator
renderer tests (25 assertions) cover arithmetic, keyboard dispatch after pointer
focus, release outside, pointer cancellation, collapse/reopen, detached retained
nodes, and disabling an ancestor between pointer down and up. Typechecking,
lint, and formatting checks pass at this point.

This is still an incomplete milestone: the remaining acceptance includes shared
frame defaults, geometry/host frame policy, themes, complete scenarios and offline
CI coverage. Later toolkit, desktop and domain capability milestones retain their
original scope.

Full verification after the input changes: `bun test` passed 2,779 tests across
416 files (23,996 assertions); `bun run typecheck`, `bun run lint`, and
`bun run format:check` passed. Scale-2 keyboard artifacts are in
`/tmp/yore-calc-keyboard/`. The DOM frame bottom edge to preserve during default
extraction is the body `::after` overlay in `window-frame-renderer.ts`, not a
layout-consuming bottom border; it intentionally disappears with collapsed body
content.

## Shared frame base and Skia shadows

`frame-defaults.ts` now owns the frame edge, background, overflow/box-sizing and
outer shadow. DOM construction consumes those values and the body pseudo-element
uses the shared edge. Scene layout applies the same base, while authored changes
continue to override it; clearing an override reveals the shared base again.
Skia paints the bottom edge inside the body without adding layout height, so it
disappears on collapse. The painter supports outer shadows (offset, spread, blur,
radius, and multiple shadows in painter order), explicitly rejecting inset
shadows until implemented. Pixel tests cover sharp/blurred exterior coverage and
exclude tinting a transparent box interior.

The actual calculator now measures 202 × 290 logical pixels in Skia, versus
202 × 290.296875 in the DOM, within the planned tolerance. Tests preserve those
bounds through digit changes and verify zero spans two tracks plus the gap.
`/tmp/yore-calc-frame/result.png` was visually inspected. The DOM frame region in
`/tmp/yore-calc-frame-dom.png` has zero changed pixels against the unchanged
reference at `/tmp/yore-calc-defaults-before.png` (x120–324, y80–372).

This completes the ordinary frame base extraction, not all frame appearance:
inactive/hover frame states and host frame policy remain outstanding, along with
the rest of milestone 1 and subsequent milestones.

Final verification: 2,780 tests pass (24,010 assertions), typecheck, lint and
format checks pass. The strengthened transparent-interior shadow assertion also
passes its targeted rerun. Final DOM reload/capture
`/tmp/yore-calc-frame-dom-final.png` retains zero changed frame-region pixels.

## Isolated window policy and placement

The browser-free host now attaches `SingleWindowPolicy`, a generic host adapter
that subscribes to existing frame intents. Close hides the retained app and marks
it closed in host state; minimize hides it and marks it minimized. Restore clears
those host states, shows and activates the same app; final host disposal releases
the mount. Collapse uses the semantic window command. No calculator identity or
engine logic exists in the policy or renderer.

`SkiaWidgetRenderer` now executes immediate geometry/placement, validates the
whole geometry command before mutation, accepts numeric/pixel/percentage lengths,
resets dimensions on null, and emits geometry-settled events. Unsupported lengths,
stacking, and timed movement still fail explicitly (clock/desktop work remains).
Mount-time frame size, placement, and minimized options are consumed. Collapse
preserves the measured width and restores authored dimensions on expansion. The
first collapsed screenshot caught the previously shrinking titlebar; the fixed
image preserves title and all controls.

`bun run render:calc -- --scenario frame --out /tmp/yore-calc-frame-policy`
produces eight PNGs, JSON input/intent/state traces, and a browsable `index.html`.
The host scenario uses real pointer hit testing for collapse/expand/minimize/close
and performs restore through host policy. The collapsed and restored images were
visually inspected. A subprocess acceptance test verifies the frame-intent order,
absence of browser globals, uniform background pixels while hidden, and identical
RGBA output after restore. Calculator tests also verify geometry movement, zero
track spans, collapse sizing, invalid-command atomicity, and actual input after
movement. Frame interaction styling, themes, fuller input/lifecycle coverage and
CI integration remain within milestone 1; subsequent milestones remain unchanged.

Verification for this increment: 2,782 tests pass (24,036 assertions, 417 files),
with typecheck, lint and format checks passing. The host policy is included in the
strict no-DOM calculator project and that project passes an additional direct
compiler invocation. The generated gallery was added after the full suite began;
the subprocess frame scenario was rerun successfully against that final CLI.

## Frame interaction appearance

The ordinary frame's inactive title/titlebar background state and close/maximize
hover glyph paths now live alongside shared frame defaults. DOM masks and Skia
paths consume the same geometry; minimize/collapse line metrics are shared too.
Skia uses live frame active/collapsed state when resolving the committed scene,
and draws the hover marks within the control bounds. Pointer cancellation also
clears hover. The browser-free frame gallery now includes inactive and hover
captures, including the collapsed double-line mark.

The strengthened subprocess pixel test verifies that hover changes are confined
to the relevant control, inactive title styling leaves the body unchanged, and
restored frames still reproduce initial pixels. The inactive, close-hover, and
collapsed captures were inspected visually. The DOM close-hover frame region is
pixel-identical to the unchanged reference (zero changed pixels at x120–324,
y80–372), comparing `/tmp/yore-frame-hover-dom-before.png` and
`/tmp/yore-frame-hover-dom-after.png`. Two existing CSS tests initially failed
because they asserted retired icon URLs and the literal `background: none`;
they now check the shared encoded paths and equivalent transparent background,
with the actual browser pixel comparison providing behavior evidence.

This covers ordinary calculator frame states. Paper/dirty/dialog variants,
transition scheduling, and wider desktop policy remain later integration work;
theme extraction and other milestone-1 acceptance items are still outstanding.

Final checks after updating the CSS expectations: all 2,782 tests pass (24,639
assertions, 417 files), and typecheck, lint and formatting pass. The next theme
work must replace the CLI's duplicate palette with shared semantic values;
`css/tokens.css` currently owns the actual light/dark/accent colors, while
`sdk/platform/theme.ts` and `fonts.ts` still provide browser-global behavior.

## Shared light/dark/accent palettes

`sdk/platform/theme-palette.ts` now owns the shipped theme colors independently
of DOM or Skia. `css/theme-colors.css` is generated from it, and `css/tokens.css`
imports that output while retaining stacking policy. A comparison against HEAD
verified all 48 previous color declarations in order and all 10 stacking
variables were preserved. The typecheck gate now checks generated CSS freshness;
editing palette data requires `bun scripts/build-theme-colors.mjs`, with no runtime
build or remote dependencies. Accent preferences reuse the shared `AccentId`.

The CPU host consumes `themePalette` and accepts `--theme light|dark` and
`--accent <id>`, removing its duplicate literal palette. Semantic tests cover
both defaults and every accent. The actual CLI subprocess tests render keyboard
arithmetic in light at scale 1 and dark at scale 2, verify background pixels and
changed display pixels, and compare every logical scene rectangle. Both hosts
produce `56`; backing dimensions change while geometry remains identical.
`/tmp/yore-calc-dark/result.png` was visually inspected.

The light DOM calculator remains pixel-identical to its unchanged reference in
the frame region. Live theme subscriptions/environment ownership and font
capability extraction remain unfinished; this change establishes shared palette
data and both initial-theme renders, not those later contracts.

Dark DOM verification also shows zero changed pixels across the frame region,
comparing `/tmp/yore-theme-dark-dom-before.png` with
`/tmp/yore-theme-dark-dom-after.png`. Final checks pass: 2,785 tests (24,784
assertions, 418 files), typecheck including the generated-theme gate, lint and
formatting. Browser session `pc-18f9c6ef70b0` currently has dark media emulation
and is on reference port 8001; restore light explicitly for light comparisons.

## Operation coverage, lifecycle and CI artifacts

The CLI `operations` scenario now drives decimal entry (including a duplicate
decimal point), negate, percent, pending addition, chained operations,
divide-by-zero and Clear through pointer hit testing. It captures each state,
asserts the real rendered label and selected operator, and records outcomes in
JSON. Pixel assertions cover changed display interiors and the exact pending
operator fill versus its cleared fill. The `Error` image was visually inspected.

`YogaLayoutBox.liveCount` counts owned native nodes from successful construction
to disposal. Repeated two-instance calculator tests draw and dispose ten mounts,
verify independent engine state, and return node/font counts to baseline. They
also verify empty retained/layout maps, cleared pointer/key state, rejected draws
and keys after unmount, and no rendering from a late application signal. These
are ownership checks, not a general native heap-leak measurement for CanvasKit.

`scripts/renderer/check-calculator.mjs` executes sixteen combinations of
light/dark, scale 1/2, and arithmetic/keyboard/operations/frame scenarios. It
writes an aggregate gallery and machine-readable results. All sixteen passed
locally at `/tmp/yore-calculator-suite/`. CI now explicitly runs the renderer
subprocess tests (the existing `bun run test` excludes most scripts) and this
scenario suite, then uploads its temporary-directory artifacts. The workflow
change has been checked locally but has not run on the remote CI service yet.

Milestone 1 is not declared complete: explicit pointer-capture behavior and the
remaining acceptance audit still need completion, and the full plan's later
renderer-environment, toolkit, shell, and domain-capability work remains.

Final verification for this increment: 2,787 tests pass (24,896 assertions,
418 files), with typecheck, lint and formatting passing. The sixteen-scenario
calculator matrix also passes independently of the test runner.

## Explicit pointer capture

The Skia input adapter now delivers semantic pointer down/move/up/cancel samples
through the existing event sink and supports capture/release commands. Capture is
per pointer identity and requires an active pointer; only the owner can release
it. Move/up outside the widget continue reaching the capture owner, while the
calculator's default click cancellation outside its original target remains
intact. Samples include logical movement, button state, pressure and pointer type;
omitted later type/primary values retain the stream's identity.

Hiding/disabling/releasing a capture owner cancels its retained stream when the
owner still exists. Up/cancel and unmount release captures and pending samples.
Input dispatch tolerates unmount from inside a callback. Generic widget tests
exercise these paths through the actual widget/kernel event protocol, including
pen samples and release attempts by a different widget. Three new tests pass,
alongside the calculator subprocess scenarios and strict no-DOM compilation.

Milestone review still finds explicit uncompleted requirements: a dedicated AST
transitive-import guard for the selected graph, stronger cross-renderer geometry
and text-raster comparisons, and complete conformance evidence for the required
layout fixture inventory. Normal passing TypeScript checks and a plausible
calculator image do not substitute for those. The subsequent milestones remain
in scope. Full enter/leave hover notifications, broader gesture/default behavior,
and native presentation adapters also remain later toolkit/host work.

Verification after capture changes: all 2,790 tests pass (24,913 assertions,
419 files), with lint/formatting and the full typecheck gate passing. The main
TypeScript project and strict calculator no-DOM project were also rerun directly
after the final sample-normalization edit and passed.

## Transitive import guard and viewport adapter separation

`scripts/check-calculator-imports.mjs` is now a mandatory typecheck gate. Its AST
walker follows static imports, re-exports, type-only and mixed imports, import
types, import-equals, require, literal dynamic imports, and reference paths.
Computed/unresolved dependencies, browser library references, and known browser
realizations fail with the dependency chain and source line. A sibling declaration
file cannot conceal a runtime source import: both are inspected when present.
The guard has explicit reviewed vendor boundaries (Yoga, CanvasKit, Solid and
TanStack); the TanStack npm boundary accepts declarations reached by type-only
imports, not runtime package imports. These trust boundaries are reported rather
than pretending to audit generated third-party internals.

The guard initially failed because the toolkit barrel reaches menus/listboxes/
popovers, which imported a viewport module that read browser-shaped globals and
installed a native listener during import. The module now exposes independent
`ViewportService` instances with explicit sources. Browser startup and DOM
realization import `dom-viewport.ts` to install the shell's native source. The
neutral module contains no global browser reads/listeners. Existing shell callers
retain a compatibility facade and the prior empty uninstalled viewport; migrating
GUI callers to environment-owned services remains milestone 2, not declared done.

The final graph contains 175 files and 540 edges. Tests cover all dependency
forms, cycles, computed/missing dependencies, and declaration/runtime siblings.
Viewport tests cover independent sources, subscription replacement, stale
callbacks, and cleanup. Browser checks confirmed a 1280×633 viewport, one resize
notification, then an actual resize to 1000×700 reflected through the neutral
service; the browser was restored to 1280×633.

The full suite passed 2,795 tests (24,955 assertions, 421 files). Targeted tests
passed after the final stale-subscription guard and DOM adapter import changes;
final typecheck, lint and formatting were rerun. Cross-renderer conformance
comparisons and remaining milestone acceptance work are next; later milestones
remain in scope.

## Cross-renderer comparison exposed and fixed a font mismatch

Inspecting the actual DOM calculator's computed styles revealed that its display
uses **Bitcount Single Ink**, while previous CPU hosts registered VT323 for every
role. Earlier CPU screenshots are therefore not typography-parity evidence,
despite correct content and geometry. The current `CORE_FONT_ASSETS` maps ui/mono
to `fonts/gf-22.woff2` (VT323) and display to `fonts/gf-02.woff2` (Bitcount). The CLI,
calculator tests and DOM display-family lowering now consume that mapping. A test
checks these role assets against the actual `css/fonts.css` face declarations.

CanvasKit successfully paints Bitcount's color glyphs. Its default font advances
were rounded (15px per glyph at size 26); enabling subpixel/linear metrics yields
15.600021px and an `Error` width of 78.00010681152344px, matching the measured
Chromium Canvas advance with the same asset. Measurement and painting share
those font settings. A pixel test verifies colored glyph pixels, not merely a
successful font constructor. Glyph coverage includes digits, decimal/minus and
`Error`; VT323 symbol checks remain in place.

Later (October 2026) the display face lost its `COLR`/`CPAL` tables so it
draws in the text colour and can follow the theme accent
(`fonts/CORE-RENDERER-SOURCE.md`). The pixel test now checks that the glyphs
are drawn in the paint colour, with no palette colour left.

Inherited letter spacing now preserves computed pixels when child font size
changes: the window's 14px/.03em becomes .42px in the 26px display, while authored
18px/.05em button spacing remains .9px. This matches inspected DOM values. The
corrected `Error` raster was visually inspected at
`/tmp/yore-calc-final-fonts/divide-zero.png`; the complete corrected sixteen-case
matrix is `/tmp/yore-calculator-font-suite/` and passes.

The DOM still mounts at 202 × 290.296875; all 19 controls are present. An immediate
post-launch measurement initially ran before the asynchronous mount existed;
subsequent accessibility inspection confirmed the completed tree with no browser
errors, and its geometry and screenshot were then captured. Full verification:
2,798 tests pass (24,989 assertions, 422 files), the typecheck gate passes, and
final main/no-DOM compiler, lint and formatting checks pass. Complete geometry
and reviewed raster conformance comparisons remain unfinished; this discovery
and correction are progress toward that acceptance, not a completion claim.

## Repeatable calculator geometry conformance

The actual DOM frame, display and all 19 keys now have a reviewed relative-
geometry fixture under `scripts/renderer/fixtures/`. The capture command uses
only the repository-pinned agent-browser driver and rejects an absent calculator,
missing display, or incomplete key set. Its companion comparator checks 84
geometry values at a one-logical-pixel tolerance, plus button containment and
non-overlap. A fresh recapture compared against the corrected-font Skia output
passes with maximum delta 0.703125 pixels (display height; frame height differs
by 0.296875). The existing subprocess acceptance
tests run this comparison in light/scale-1 and dark/scale-2 scenarios.

The fixture README records provenance and reproduction. Title-label inline boxes
and text rasterization are explicitly outside this particular geometry fixture;
those and the remaining layout conformance inventory still require review before
milestone 1 is complete. The full later milestone scope remains unchanged.

## Grid conformance: fixed minima and relayout

The real Skia nested-grid fixture exposed two related gaps. The adapter used
plain `1fr` for default columns while the DOM renderer uses `minmax(0, 1fr)`.
Correcting that mapping exposed a grid-engine bug: its intrinsic sizing pass
also grew flexible tracks with fixed minima from item content. A large label
moved between columns therefore changed their widths. The readable Yoga source
patch now limits that pass to intrinsic minima, and the WASM bundle was rebuilt
from the pinned source recipe. `vendor/yoga/GRID-PATCH.md` records the cause,
specification basis, rebuild procedure and regression evidence.

The real renderer test now passes all 18 assertions across nested flex/grid,
row-crossing span placement, unequal row heights, resize, changed intrinsic text,
reordering and retained identity. The standalone engine probe verifies both
fixed and automatic minima so the fix cannot hide all intrinsic contributions.
All 718 upstream layout tests still pass (25,360 assertions). These checks do not
establish subgrid, auto-fill or full toolkit layout conformance; those remain
within the unchanged plan.

Follow-up verification for this grid change: 65 renderer/calculator tests pass
(1,521 assertions); repository typecheck, lint and formatting checks pass. The
full repository test suite was not repeated for this isolated engine correction.

## Font provenance and grid contract inventory

`fonts/CORE-RENDERER-SOURCE.md` records the actual production font subset versions,
embedded copyright/license metadata and SHA-256 values. Complete upstream OFL
notices accompany the two core faces. The asset test now checks those recorded
bytes as well as the DOM mapping. FontTools was downloaded into a temporary
cache for inspection only; it is not a runtime dependency. The original subset
URLs remain unavailable and are explicitly not invented.

`docs/renderer-grid-conformance.md` maps every public grid property to concrete
callers, engine/adapter operations and verified versus missing fixtures. It
records subgrid, both auto-fill variants and intrinsic track keywords as
unfinished requirements. The new adapter fixture verifies mixed px/%/fr columns,
explicit/implicit rows, resize and track replacement; all 8 focused font/layout
tests pass (43 assertions). A subsequent real-renderer fixture verifies the same mixed tracks, explicit/implicit
rows, resizing, and a live `bindGridTracks` signal update without replacing scene
identity (both real-grid tests pass, 26 assertions). Other inventory gaps remain.

## Grid alignment and visibility conformance

A new real-renderer fixture exposed another proposal-engine mismatch: `FlexEnd`
was ignored for grid item alignment and treated as start for track alignment.
The toolkit maps semantic end to this CSS-compatible value. The readable source
patch now handles End and FlexEnd alike in the grid algorithm; the vendored WASM
was regenerated. `vendor/yoga/GRID-PATCH.md` records the source behavior and the
CSS Box Alignment reference.

The standalone probe covers both aliases for item/content alignment, self
versus inherited alignment, and negative free space. All 718 upstream layout
tests pass (25,360 assertions). Four real Skia grid fixtures pass (39 assertions),
including center/end/distribution/reset and hidden/revealed/detached/reinserted
children preserving scene identity. The grid inventory records these as verified;
baseline, remaining distribution variants and the larger unsupported grid
features remain unfinished.

Final verification for the alignment rebuild: (pass) dispatch failure must not double-reply > a failure BEFORE any reply still reports EIO [0.03ms]; 2804 pass; 0 fail; 25047 expect() calls; Ran 2804 tests across 423 files. [39.52s]
Repository typecheck, lint and formatting gates also pass.

## Native responsive grid columns

Both public responsive column modes now run through a typed native Yoga API:
fixed-width auto-fill and minimum-width/flexible auto-fill. The engine determines
repetition from actual content-box constraints before placement, preserving one
native node per semantic widget. Definite/min/max/indefinite width rules are
covered by a standalone probe. Padding, gutters, narrowing below one track,
retained empty tracks, resizing and switching back to fixed column counts are
covered through the real renderer.

A real DOM widget comparison captured all five children at 300, 200 and 70px in
both modes. The first probe mistakenly read the renderer's injected style node;
it returned zero children and was rejected. The corrected probe reads the grid
and yields five rectangles per size. The checked-in geometry fixture now gates
all rect components within one logical pixel. DOM and CPU raster captures were
visually inspected: three tracks on the first row, two on the second, with the
flexible mode distributing remaining width. The temporary fixtures were removed
from the browser afterward. Theme colors were not compared in this geometry
check (DOM dark, CPU light).

Verification: all 718 upstream layout tests pass; 71 renderer/calculator tests
passed before the added DOM-reference assertions, and the six real-grid tests
then passed all 185 assertions. Repository typecheck passed after the engine/API
change. Subgrid, intrinsic track keywords and the remaining broader milestones
are still required. Native auto-fill is not evidence of arbitrary CSS repeat
lists or auto-fit support, neither of which is exposed by the current toolkit.

Final auto-fill checks after adding the DOM fixture: 71 renderer/calculator tests
pass (1,696 assertions); typecheck, lint, formatting and diff whitespace checks
pass. The full repository suite was not rerun for this extension; its last run
was the preceding alignment change (2,804 tests).

## Max-content grid sizing

Implemented native max-content track sizing and exposed it through the existing
semantic track lengths and automatic-row keyword. The engine handles both
non-spanning and spanning max-content minimum contributions. Its enum source is
updated and regenerated during the vendor build, keeping the C++/WASM/TypeScript
values synchronized. The artifact was rebuilt from the pinned source recipe.

The standalone probe verifies that 180px content remains 180px in both 100px and
300px containers, including a two-track span. Seven real-grid tests pass (226
assertions), including actual text, resize, content mutation, narrow overflow,
adjacent fractional sizing and reset. Matching DOM widgets with explicit VT323
fonts provide the new geometry fixture; all 32 compared rect components pass.
The first DOM probe inherited a different desktop font and was discarded before
recording the matched fixture. All 718 upstream layout cases pass.

Min-content remains an explicit gap: the proposal currently approximates that
contribution using max-content measurement, which is insufficient for the public
min-content keyword. Subgrid and later environment/shell/capability milestones
also remain in scope. Max-content completion does not establish those features.

Final max-content verification: 72 renderer/calculator tests pass (1,737
assertions), with repository typecheck, lint, formatting and whitespace checks
passing. The full repository suite was not repeated for this extension.

## Native paragraph measurement foundation

Added `SkiaParagraphText` as an owned adapter around the current CanvasKit
Paragraph API. It registers only supplied font bytes and measures minimum and
maximum intrinsic widths, width-dependent line count/height/baseline, and paints
using that same paragraph layout. Builder and paragraph handles are released in
finally blocks, including missing-glyph failures; the font provider is explicitly
owned and disposed. The implementation uses CanvasKit's required ParagraphStyle
constructor rather than passing an incompletely initialized native value object.

Real CanvasKit tests establish `alpha beta` at 20px VT323 as 80px max-content,
40px min-content and two 20px lines at width 48. Both lines contain rasterized
ink. No-wrap and non-breaking-space minimum widths remain 80px, and repeated
measurements return transient handle counts to baseline. Thirty assertions pass;
the strict no-DOM compiler also includes the new adapter.

This is a prerequisite, not completed min-content support. The widget renderer
still uses its established single-line text path. Next integration must carry
width/measurement intent through Yoga, share paragraph layout with painting,
resolve baseline and whitespace behavior against DOM, and implement the remaining
preformatted/emergency-break modes. The paragraph adapter explicitly rejects
those modes for now. Native paragraph breaking alone is not a claim of complete
CSS whitespace, overflow, shaping or text-editing parity.

## Width-dependent text in the real renderer

The Skia target now forwards Yoga's width constraint to text measurement. Normal
text that needs wrapping uses the owned Paragraph adapter for both measurement
and painting; unwrapped text keeps the previously verified glyph path. Font bytes
are retained privately for lazy paragraph-provider creation and released with the
text owner. Intrinsic text queries expose genuine min/max widths for subsequent
engine integration. Normal ASCII whitespace collapses while non-breaking spaces
remain intact.

The real grid fixture now verifies two 20px lines at 48px width, one line after
widening to 100px, nowrap toggling, movement of the next row, and disposal. Actual
DOM widgets with matched VT323 typography produce identical box values (40/20px
label heights, 54/34px root heights, next-row y=44/24). Temporary DOM and CPU
screenshots were visually inspected: both words and the following row are
present at the expected positions. Colors were not matched in that comparison,
and broader text raster parity is not established. The browser fixture was
removed after capture.

SkParagraph's emergency breaking differs from CSS normal overflow when the
available width is below the minimum word width. The adapter explicitly rejects
that case instead of silently breaking words. Preformatted whitespace and
emergency-break modes also remain unfinished. The min-content grid keyword is
still unsupported until the engine measurement intent and these text boundaries
are fully integrated; this change is the width-dependent measurement prerequisite.

Final wrapping verification: 2811 pass; 0 fail; 25278 expect() calls; Ran 2811 tests across 424 files. [38.95s]
Typecheck, lint, formatting and whitespace checks also pass.

## Min-content automatic rows

The actual public min-content grid API is automatic rows; it now lowers to a
distinct native track keyword. The source patch adds min-content minimum/maximum
phases and the spanning content-minimum phase, with generated C/JS enum values.
Row contributions use the resolved inline width and therefore the actual wrapped
block height. The engine artifact was rebuilt after the spanning phase was added.

The real renderer fixture verifies 40px content at width 48, 20px at width 100,
no stretching into a 120px container, and resetting to/from fixed row heights.
Matching DOM widgets produce the same child geometry at both widths. Native
probes also cover a two-row span and zero authored minima. Both probes pass on
the final rebuilt artifact.

This resolves the public automatic-row keyword, not the proposal's broader
minimum-inline approximation. Min-content column tracks are rejected in the
bindings, including minmax bounds. Intrinsic inline contributions for nested
content, long-word overflow, preformatted text and subgrid remain unfinished.
The remaining renderer/environment/shell/capability milestones are unchanged.

Final min-content-row verification: all 718 upstream layout tests pass (25,360
assertions); 77 renderer/calculator tests pass (1,789 assertions); repository
typecheck, lint, formatting and whitespace checks pass. The full repository suite
was not repeated for this extension.

## Explicit environment-owned roots and CPU mounting

Added `UiEnvironment` with value-oriented geometry/preferences, asset/font,
keyboard, scheduling and root-mount capabilities. Renderer targets stay inside
host closures. Mounted widget descendants read their current owning environment
from the kernel; detaching clears it and remounting inherits the new owner. The
kernel uses the environment scheduler when provided, coalesces pending patches,
and cancels queued work on explicit flush/unmount.

`ManualUiScheduler` provides deterministic per-host microtasks, timers and frame
advancement; `UiKeyboard` supplies an independent handler stack with consumption
and teardown. Ownership tests cover two environments, migration of a tree,
direct root disposal releasing its mount, cancellation during frame dispatch,
keyboard isolation, invalid host setup and continuing teardown after one root
throws. All 36 focused assertions pass.

The actual CPU calculator harness now mounts via its environment, with local-only
asset reads, loaded-font readiness, fixed target geometry/preferences, an owned
clock/keyboard stack and ordered resource teardown. All 16 arithmetic/keyboard/
operations/frame × theme × scale scenarios pass, and teardown checks zero roots,
pending scheduler jobs and font handles.

This is the first consumer migration. The browser's existing ambient standalone
mount registration and callers remain and must be removed after migration;
no claim of completed toolkit separation is made. Browser environment bootstrap,
owner-context propagation into standalone menus/popovers/surfaces, remaining
ambient services and the canvas gallery/desktop are still outstanding.

Final environment-foundation checks: 2,816 repository tests pass (25,322
assertions), typecheck/lint/formatting pass, and all 104 generated calculator PNGs
have identical decoded RGBA pixels to the earlier corrected-font CPU captures.
A current arithmetic result was also visually inspected. The environment
migration therefore preserves the reviewed calculator rendering across the
sixteen-scenario matrix; this does not complete the outstanding browser/GUI
consumer migrations.

## Explicit browser environments, overlays, and menu ownership

The DOM renderer no longer installs a mount provider or viewport source when
imported. `shell/bootstrap-ui.ts` explicitly creates the browser host and installs
the desktop's selected environment. `sdk/system/environment/internal/ui-environment.ts` retains only that
semantic environment; importing it does not initialize a browser or choose a
backend. `sdk/platform/widget-mount.ts` and its global registration API were
deleted. All former standalone callers now mount through an explicit
environment, including notifications, wallpaper/toy surfaces, screensaver
backdrops, taskbar surfaces, menus, popovers and listboxes. Two unused native
mount bridges were removed; preview-stamp mounting now receives its environment.

`dom-ui-environment.ts` owns native geometry/resize/scale observation, theme and
motion preferences, font readiness, asset reads with cancellation, keyboard
translation, root mounting and resource teardown. `dom-ui-scheduler.ts` owns
microtasks, timers and animation frames. Font family lowering and readiness
share `dom-fonts.ts`. Application-window mounting also records environment
ownership through `UiEnvironment.ownMount`; native modal/desktop destination
selection still lives in the existing browser window host and is not yet a
renderer-neutral desktop implementation.

Surface, Overlay, Popover and Listbox now require a context for standalone
mounting. Embedded listboxes inherit their mounted root's environment.
`Widget.requireEnvironment()` makes missing ownership an explicit error.
Popover placement failure releases its mount and keyboard handler. Listbox
highlight work is coalesced and cancelled on disposal. Enter/exit animation
helpers use the owner's motion preference and scheduler, with pending exit
completion released on disposal. They no longer read global rAF or media queries.

Menus keep their stacks, safe-zone timers and async request generations per
environment. MenuButton, Select and inline completion use their owning widget's
environment; standalone program menu callers pass the shell environment. The
desktop keyboard broker delegates to that same owned stack rather than
installing a second native dispatcher. Late menu items cannot mount after their
request is superseded or their environment is disposed.

The full browser regression exposed a timing bug absent from the initial
isolated tests: Enter after ArrowRight reached the parent before the submenu's
readiness continuation registered its handler. Captured registration/key traces
proved the ordering. Menu keyboard ownership now starts at semantic mounting,
before font/style readiness. A deterministic delayed-readiness regression test
verifies activation and teardown before readiness resolves.

The same browser suite confirmed a pre-existing semantic-parent boundary bug:
`customDialog({parent: semanticWindow})` was accepted by an `unknown` parameter,
but `windowAt()` recognized only native frames/handles, resulting in a centered
modal. Dialog and file-picker parents are now typed `Window | null` and resolved
through the internal semantic-window mapping. Gecko prompt policy carries the
same precise parent type; Run's remaining internal native window is converted
at its file-picker call. The browser suite verifies the resulting attached
sheet, inert parent body, dismissal and inert restoration. Full window-policy
and dialog-host separation remains milestone 3 work.

Verification for this change:

- `bun test`: **2,822 pass, 0 fail, 25,357 assertions** across 426 files.
- `bun run typecheck`, `bun run lint`, `bun run format:check`, and
  `git diff --check` pass.
- `scripts/e2e/fixtures/dom-ui-environment.mjs`: **21 native-browser checks**,
  including independent targets and menu stacks, real resize observation,
  keyboard/default prevention, assets/fonts, migration between environments,
  cancellation and root teardown. It also runs in the retained E2E suite.
- `bun scripts/e2e/retained-dom-renderer.mjs` passes identity, input, SplitView,
  Sidebar, SearchField, Tree, IconGrid, VirtualList, reorder, persistence and
  disposal checks. All six generated screenshots were visually inspected.
- `bun scripts/e2e/yoreui-dom-public-api-removal.mjs`: **12 browser acceptance
  groups pass**, covering menus/submenus, popovers, frames, taskbar geometry,
  dialogs, mobile Start Menu, listboxes, Quick Look, Gecko popups, file-picker
  flows, parented sheets, document history, cluster movement and native guest
  host boundaries. This tests host contracts, not a full guest OS/application.
- All **16 CPU calculator scenarios** pass in
  `/private/tmp/yore-owned-ui-calc-suite`; all **104 PNGs have identical decoded
  RGBA pixels** to the previously inspected corrected-font matrix. Browser Calc
  also produced `3` using actual pointer and keyboard input, with all 19 keys,
  display, title and enabled frame controls visually checked.

The existing browser suites contained stale fixtures from earlier API
migrations. They now use explicit environments, private test-widget imports
where those classes are not public toolkit exports, observable tooltip
dismissal, the current custom-scrollbar projection, semantic quick-launch
labels, current Gecko host location, the window-history registry, and semantic
guest-host Box/Window contracts. No retired public widget exports, DOM body
mounting API or native expando was restored to satisfy a test.

This completes the ambient standalone-mount removal, not milestone 2 as a
whole. Remaining work includes semantic outside-press identities (current
callers still inspect native ID strings), the remaining ambient GUI services
and readiness polling, renderer-neutral window content/default recipes,
complete grid/intrinsic-text/scroll/image coverage, the canvas gallery and
browser canvas host, and then desktop/capability/native-host integration.
Independent browser-target service and input tests do not prove complete
target-local coordinate normalization for every existing DOM measurement and
fixed-position portal. Cross-display scale notification is implemented but
has not been exercised with a real display move. Remote CI has not been run.

### Semantic outside-press identities

Outside-press events now expose `targetWidgets: readonly WidgetId[]`, ordered
from the hit widget through its ancestors. DOM rendering maps realized elements
privately to widget identities and removes those mappings on teardown; native
control IDs no longer participate in menu or flyout dismissal decisions.
Explicit DOM environments limit delivery to their own input boundary. Menu
exemptions use the active surfaces in the owning environment, while Start Menu,
task switcher and volume callers retain their semantic trigger identities.

Skia derives the same path from retained scene ancestry. Hit testing includes
non-interactive foreground content, then chooses the nearest interactive
ancestor for pointer dispatch. Outside handlers are snapshotted and rechecked
for disposal before delivery. Cross-root canvas overlay input composition
remains host integration work; this does not establish complete canvas menus.

Validation:

- All 2,826 unit tests pass (25,373 assertions across 426 files).
- Type checking and architecture gates pass.
- Both retained DOM and desktop acceptance browser suites pass; the latter
  includes all 12 acceptance groups.
- Nine additional native outside-press checks cover semantic ancestry,
  separate targets, renamed/forged native IDs, mapping cleanup, and disposal
  during event delivery. Recording-menu tests cover environment-local submenu
  exemptions; Skia tests cover non-interactive hits and disposal.
- All 16 CPU calculator scenarios pass. All 104 decoded PNGs are pixel-identical
  to the corrected-font baseline.

This closes the semantic outside-press item listed above. The other milestone
2 and later integration gaps remain open. Remote CI has not been run.

### Inline-completion dismissal ownership

Inline completion now schedules delayed blur dismissal through its owning UI
scheduler. Repeated blur replaces the pending job, refocusing cancels it, and
both explicit detachment and widget disposal cancel it and close the popup.
This removes another ambient GUI timer and prevents an old blur from dismissing
suggestions after focus returns. Two headless regression tests (11 assertions)
verify environment isolation, the 150 ms delay, coalescing, refocus, explicit
detachment and automatic widget teardown. Full type checking passes. A fresh
browser interaction check of inline completion itself remains outstanding.

### Text-control attachment actions

TextControl autofocus/select-all no longer poll requestAnimationFrame while
waiting for attachment. WidgetNode retains one-shot attachment actions, schedules
them through the mounted environment, and cancels scheduled delivery on detach
or disposal. Pending actions follow a move to another renderer; completed actions
do not repeat on reattachment. Commands still flush pending renderer patches
before execution. Low-level mounts without services use a cancellable standard
microtask, with no browser frame dependency. This is attachment readiness, not
an assertion that asynchronous fonts or all renderer assets are ready.

The focused kernel and text-control suites pass (18 tests, 75 assertions), full
type checking passes, and all 12 desktop browser acceptance groups pass. Tests
cover detached construction, later insertion, one-shot execution, migration
between environments, and disposal before delivery. The wider milestone 2
layout, recipes, gallery and canvas-host requirements remain open.

### List navigation scheduling

List keyboard navigation now schedules scroll-into-view on its owning UI
scheduler, coalesces rapid navigation to the final row, and cancels pending
scroll on disposal. Delivery also checks the current environment so work queued
by a former host cannot command a widget moved elsewhere. A deterministic
headless test verifies selected-row state, deferred/coalesced renderer commands,
and disposal. Full type checking and the retained DOM browser acceptance suite
pass. CardTable's global animation timers and preference reads are still an
open shared-widget scheduling gap.

### CardTable environment scheduling

CardTable now reads reduced-motion preferences and gesture time from its owning
UI environment and schedules animation delays there. Detached construction
settles motion immediately. The table tracks pending delays; disposal cancels
them and resolves their promises, preventing stranded animation callers.
Continuations check that their original environment still owns the table.
The card tests no longer install a fake browser matchMedia global. The focused
card/geometry suites pass (25 tests, 117 assertions); full type checking passes.

Browser acceptance is **not complete**: `retained-solitaire.mjs` times out waiting
for Lifetime statistics to dismiss after an outside interaction. This must be
resolved before accepting the CardTable/browser checkpoint. The current DOM
outside-press listener runs on document pointerdown in the bubble phase; the
Solitaire panel uses a delayed arm and does not exclude its trigger semantically.
These are inspected investigation leads, not yet a proven cause. See
`/private/tmp/yore-card-browser.log` for the reproduced failure.

### Solitaire dismissal regression resolved

Native capture/bubble tracing reproduced the statistics failure at the second
Statistics trigger click, after ordinary outside dismissal had already passed.
Pointer-down dismissed the panel before the trigger's click toggled it open
again. The panel now excludes the semantic trigger WidgetId, and the former
setTimeout-based arm is removed. `bindOutsidePress` forwards its typed event so
callers can express ownership exclusions without native control IDs.

The recording regression verifies trigger exclusion and ordinary outside
 dismissal. The full retained Solitaire browser test passes: statistics toggle,
inside/outside presses, stock taps, captured drag/snap-back, all four game
rebuilds and quit. Its statistics screenshot was inspected for the title/menu
controls, seven tableau columns, stock/foundation region, and all four stats
rows. Browser tracing remains failure-only diagnostics in the test. This closes
the browser failure recorded in the preceding CardTable checkpoint.

### Explicit reduced-motion queries

The GUI `prefersReducedMotion` helper now requires a UiEnvironment and reads
that environment's preferences. It no longer imports the ambient browser media
adapter. Taskbar tray, volume and collapse callers explicitly supply the selected
desktop environment. A headless two-environment regression, full type checking,
and all 12 desktop browser acceptance groups pass.

The GUI color-scheme helper remains ambient: it lazily creates one shared signal
and retains a browser preference listener without an owner. Migrating that helper
requires exposing color scheme in environment preferences and preserving reactive
updates and listener teardown for its canvas-scene callers; this is still open.

### Environment-owned color scheme

UI preferences now include an explicit light/dark color scheme. The DOM adapter
reports its observed media condition; the CPU calculator reports the selected
scenario theme. GUI `prefersDark` requires an environment and caches a separate
reactive signal per environment. Environment teardown owns and removes the
preference subscription and cache entry, including during teardown failures.
Clock, Usage, Glider, Mandelbrot and both toy hosts now pass their mounted owner.
The GUI helper no longer imports the browser preference adapter.

Validation: 2,835 unit tests pass (25,412 assertions across 431 files), including
independent schemes, reactive updates and subscription disposal. Clock browser
acceptance passes real canvas pixel changes in both scheme directions, ticking,
canvas identity, month buttons, keyboard and disposal. Its screenshot was
inspected: analog face/hands, digital time/date, month navigation, weekdays and
calendar grid are present. The old Clock test's retired `$root` lookup was
replaced with the existing digital-time locator. The CPU calculator arithmetic
scenario still passes. Other migrated scene apps have not each received a fresh
browser smoke test, so that broader visual verification remains outstanding.

### Migrated scene browser smoke checks

Using the pinned agent-browser driver, opened Glider, Usage, Mandelbrot,
Arkanoid wallpaper, Snake wallpaper and `snake-app` (the separate windowed
entry) on the running desktop. No browser exceptions were recorded. Inspected
captures in `/private/tmp/yore-scheme-{glider,usage,mandelbrot,arkanoid,snake,snake-window}.png`.
Usage displayed its folder table and labeled sunburst; Mandelbrot painted the
fullscreen fractal while retaining desktop obstacle regions; both toy host
paths painted their game/HUD or game-over state. Test apps were closed afterward.

Glider's patterned playfield looked unusual, so it was compared with the
unchanged reference server on port 8001 using matching dark media preferences.
The reference has the same pattern and room/HUD presentation; this is not new
evidence of a color-scheme migration regression. Reference capture:
`/private/tmp/yore-scheme-glider-reference-dark.png`.

These are runtime/visual smoke checks, not complete gameplay or layout parity
claims. The windowed Snake capture extends below the desktop work area, so
window sizing/work-area behavior remains part of the upcoming shared window
content and shell-policy work. Browser canvas-backend parity is still open.

### Shared window-body defaults

Extracted `WINDOW_BODY_LAYOUT` into renderer-neutral frame defaults. Both the
semantic WindowBody and transitional DOM content wrapper now use the same
border-box, column/flex, full-width and zero-minimum-size contract. The DOM-only
seven-style initialization is removed. This gives a non-DOM renderer the
content sizing defaults previously hidden in the native wrapper.

Validation: window tests pass; full type checking and the retained DOM browser
suite pass. All 16 headless calculator scenarios pass, and all 104 decoded PNGs
are pixel-identical to the corrected-font baseline. Root-to-content style
forwarding still exists and must be removed with migration of root-styling
callers; this change does not claim that the window-content boundary is complete.

### Explicit window content styling: first caller migration

Added `scripts/renderer/audit-window-content.mjs`, a TypeScript-symbol-based
inventory of inherited methods invoked on semantic Window values. It reports
file/line/method/expression and intentionally includes lifecycle/service methods
for review rather than treating every inherited call as style debt. The initial
inventory contained 286 calls; after this migration it contains 274.

Clock, Help, TIC-80, Paint and Text now apply content layout/background to their
explicit WindowBody. Their root variables still refer to the Window, and child
composition continues through Window's existing body delegation. Frame commands
and application return types are preserved. DOM forwarding remains temporarily
for unmigrated callers; removal is not yet safe.

Validation: full type checking and 29 relevant unit tests pass. Clock and Help
browser acceptance pass; Help verifies 820x560 geometry, tree/tabs, document
links, navigation and disposal, and its screenshot was inspected for those
components. The Help fixture's retired root access was updated to the current
body locator/window identity (with legacy measurement access retained only for
its reference mode). Paint, Text and TIC-80 have not each received a new browser
interaction pass for this change.

### Window-root content forwarding removed

The reviewed initializer migration moved content styling in 78 declarations
across 71 files while preserving Window variables and call/argument order.
`scripts/renderer/migrate-window-content.mjs` previews changes by default and
writes only with `--write`; mixed horizontal layout was left for manual review.
The remaining Butler, conditional minimum-width, Wine background and WASM-4
return-expression cases were migrated manually. The current typed inventory
reports eight inherited Window calls, all mounting, ownership, environment
access or pointer handling, with no remaining detected content-style calls.
This inventory is not proof against erased/generic types or computed access.

DOM realization no longer copies application-window layout/paint onto its body
content wrapper, and root attachments no longer alias the body content element.
Body state owns content styling; frame patches target the frame. Initial browser
acceptance exposed that generic column layout cleared the frame's native
absolute positioning. The DOM frame now supplies its owned absolute positioning
when applying layout, fixing drag without restoring content forwarding.

Validation: full type checking passes; the batch unit suite passed 2,835 tests
(25,412 assertions). All 12 desktop browser acceptance groups pass after the
positioning correction, including drag/resize and guest-host contracts. The
Solitaire browser suite passes its stats, card input, snap-back, game rebuilds
and quit checks; its screenshot was inspected for frame/menu, stock/waste,
foundations and all seven tableau columns. Full lint/format checks and diff
whitespace validation pass. Not every migrated application has received a fresh
visual pass, and a stronger static regression gate for root styling remains to
be added. The DOM body still has a private realization wrapper; it now receives
only the semantic body's state, not application-window state.

### Window content regression gate

`audit-window-content.mjs --check` is now part of the full typecheck command.
Its shared analyzer derives fluent styling methods transitively from the
Widget layout/paint calls and identifies actual semantic Window declarations,
including subclasses. It checks member access (not only calls), covering
aliases, nullable/optional access, literal string brackets and extracted methods.
The regression fixture proves these cases are rejected while body styling,
frame commands and unrelated same-named classes are allowed. Erased `any` or
base-Widget types and dynamically computed member names remain explicit limits.
Malformed compiler configuration fails the command; normal compiler checks
still run independently in the typecheck pipeline.

Full type checking, the focused gate regression and lint pass. Broader retained
Filer/Internals browser acceptance also passes after body migration. Its Filer,
catalog and process screenshots were inspected for navigation, headers, rows,
glyphs/custom cells and action buttons. Updated the app-writing guide to require
content styles on WindowBody and document its shared defaults. This gate guards
the removed forwarding behavior; it does not establish full renderer parity.

### Raster-image resource ownership foundation

Added renderer-private `SkiaImages`, which reads encoded bytes through an
explicit host asset callback and owns decoded CanvasKit images per WidgetId.
Unchanged sources reuse the same request/result. Replacement and deletion abort
old requests, settle pending callers as cancelled, and release native images.
A late response from a provider that ignores abort cannot decode or publish.
Read/decode failures are explicit results; a changed source can recover.
Disposal is idempotent and prevents new loads.

Three CPU tests (22 assertions) use real CanvasKit decoding and actual red RGBA
pixels, and cover duplicate-source reuse, replacement, ignored abort, disposal,
load/decode failure and recovery. Full type checking and targeted lint pass.
This is the resource-lifetime component, **not completed Image widget support**:
retained source synchronization, image load/error events, intrinsic layout,
contain/cover/fill painting and redraw scheduling still need integration and
shared browser/headless conformance fixtures.

### Retained Image integration in Skia

Skia trees now synchronize Image sources with their owned image resources after
mount/patches, publish semantic image-load/image-error events, and notify an
optional host invalidation callback. Source replacement/removal and unmount
release resources; stale completion checks use request identity. Asset reads
come from the explicit Skia target service. Missing asset services produce the
same observable image-error path as failed reads.

The painter draws decoded images using fill, contain or cover (and the existing
paint object's none/scale-down choices), centers them in the content box and
clips cover overflow. Pixelated/crisp-edge state selects nearest sampling;
normal rendering uses linear sampling. Layout uses decoded intrinsic dimensions
and preserves aspect ratio for one explicit dimension without overriding two
explicit dimensions. Image readiness remains represented by load/error events;
this does not change generic stylesheet/attachment readiness semantics.

Validation: the Skia test set passed 28 tests/1,528 assertions before adding the
extra explicit-dimension case; the final focused Image widget suite passes three
tests/15 assertions. Tests check actual stripe-image pixels for fill, letterbox
and cover crop, intrinsic/one-dimension geometry, load/error/invalidation and
removal cleanup. Full type checking passes, and all 16 headless calculator
scenarios still pass in `/private/tmp/yore-image-calc`.

Image support is not yet accepted as full DOM parity: shared browser conformance
fixtures still need to cover min/max and percentage constraints, unresolved
assets/alt presentation, dynamic fit/layout, orientation/format behavior and
clipping details. The browser canvas host and gallery remain open milestones.

### Shared image-sizing conformance

Added one renderer-neutral Image construction fixture shared by CPU tests and a
DOM browser fixture. All eleven cases agree on exact geometry: natural size,
explicit width or height, explicit auto in the other axis, two explicit sizes,
minimum width/height, maximum width/height, and percentage width.

The fixture exposed two Skia defects: authored `auto` incorrectly suppressed
intrinsic aspect-ratio inference, and minimum dimensions grew one axis without
transferring the image ratio. Both are corrected. The focused image suite passes
three tests/24 assertions; all eleven native cases were exercised through
agent-browser and matched. Full type checking and targeted lint pass. The DOM
fixture is also wired into retained-dom-renderer.mjs for subsequent CI runs.

Conflicting min/max constraints, borders/padding, additional percentage/indefinite
containing-block cases, alt/loading presentation and image-format/orientation
behavior remain outside this verified image subset.

### Image content-box measurement

Expanded the shared image fixture to sixteen cases with intrinsic padding,
padded explicit/minimum width, borders and content-box sizing. The first padded
case exposed that applying Yoga aspectRatio to the outer image box distorted
intrinsic geometry. Image measurement now uses the engine's exact width/height
constraint modes, which refer to the content box, instead of injecting an
inferred outer-box aspectRatio. Minimum-size transfer subtracts border/padding
for border-box sizing and preserves content-box dimensions. Authored aspectRatio
remains authored layout state.

All sixteen shared cases pass in the real DOM renderer and CPU Skia renderer.
The complete retained DOM browser suite passes, along with 35 renderer/layout
tests (1,572 assertions), full type checking and all 16 calculator scenarios.
The measure callback's additional constraint metadata leaves existing text
callbacks unchanged. Conflicting constraints and the other image conformance
items listed previously remain open; this is not a full CSS replaced-element
sizing claim.

### Skia programmatic scrolling foundation

Skia now implements scroll-to and scroll-to-end commands with per-widget retained
offsets, clamping, semantic scroll events and host invalidation. Layout projects
those offsets through descendant viewport geometry, so painting and hit testing
use the same scrolled positions. Scroll extents include descendant overflow,
with nested clipping boundaries stopping extent propagation. Explicit `scroll`
overflow now clips in the painter as hidden/auto already did. Patch application
reclamps offsets after content shrink and removes detached/disposed ownership;
unmount clears all scroll state. Callback-driven disposal is guarded.

The regression exercises real pixels before/after scrolling, clamped offsets,
clicking the visible formerly-offscreen row, content shrink, negative offsets,
scroll-to-end, disposal from a scroll handler and final cleanup. Thirty Skia tests
pass (1,556 assertions), full type checking passes, and all 16 calculator scenarios
pass. Targeted lint and whitespace validation pass.

This is not complete scrolling support: wheel input, scroll-into-view, scrollbar
presentation/dragging, shared DOM conformance, mixed-axis overflow normalization,
complex nested extents and re-clamping after asynchronous intrinsic-size changes
remain open. Lists/menus that request scroll-into-view still encounter the explicit
unsupported-command error until that command is implemented.

### Skia scroll-into-view

Implemented semantic scroll-into-view with start/center/end/nearest block
alignment and nearest inline alignment. Each scrollable ancestor is processed
from the inside out using updated viewport geometry. Nearest leaves fully
visible targets, and targets spanning both viewport edges, in place. Ownership
is rechecked between ancestor operations because scroll callbacks can dispose
or reparent widgets.

A shared ScrollView fixture now runs in both CPU Skia tests and the retained DOM
browser suite. All four alignments match exact offsets; a nested fixture reveals
the last row through both inner and outer viewports. Additional helper tests
cover small/oversized nearest intervals. The complete retained DOM browser suite
passes, along with 33 Skia/alignment tests (1,576 assertions), full type checking
and targeted lint. This closes the explicitly unsupported scroll-into-view
command for this slice. Wheel/default scrolling, scrollbars, mixed-axis overflow
and the other scrolling conformance gaps remain open.

### Skia wheel input and default scrolling

Added value-based wheel input with semantic event dispatch before default
scrolling. Prevent-default/consume suppress default movement; stop-propagation
alone does not. Pixel deltas use logical coordinates, page deltas use the
candidate viewport, and line deltas require a positive host-selected lineStep
when default scrolling is needed. Unconsumed Ctrl-wheel remains host zoom policy;
Shift with a vertical-only delta selects horizontal default movement.

Default scrolling chooses eligible auto/scroll containers along the hit ancestry,
clamps at boundaries, and tries outer containers when an axis cannot move. Hidden
overflow remains programmatically scrollable but is skipped for wheel defaults.
The result tells the host whether widget handling or scrolling consumed input.

Tests cover inner scrolling, boundary chaining without passing a partially used
delta to the outer container, line/page conversion, missing lineStep, outside
hits, Ctrl-wheel handoff, prevention and propagation. A native browser fixture
uses real wheel input to verify inner movement, stop-propagation behavior and
prevent-default; it is included in the full retained DOM suite, which passes.
Thirty-three renderer/alignment tests pass (1,590 assertions), full type checking
and targeted lint pass. Native wheel latching/inertia, mixed-axis chaining and
scrollbar interaction still need conformance coverage; this is not a claim of
complete platform wheel-policy parity.

### Image resource changes reconcile scroll offsets

A new CPU regression reproduced a stale scroll position: an intrinsically sized
image, displayed at 32 × 16 in an 8 × 8 container, retained `scrollTop = 8` after
its source was replaced and its decoded resource was released. Patch application
previously clamped against the old image before synchronizing resources.

Skia now synchronizes image resources before reconciling offsets, and reconciles
again when image loading completes. The common reconciliation method snapshots
IDs, checks current attachment and offsets after callbacks, and stops on unmount.
Image completion also rechecks job identity after reconciliation because a scroll
handler may replace the source or dispose the mount.

Verification: the new regression failed with offset 8 before the fix and passes
with offset 0, the expected semantic scroll notification, and white output pixels
after the failed replacement. All renderer-directory tests passed (86 tests,
1,764 assertions), full typecheck passed, and targeted lint passed. This check
covers resource replacement; it does not establish all asynchronous intrinsic
layout or mixed-axis overflow behavior. Full desktop/native-host integration and
the remaining renderer conformance work are still outstanding.

### Mixed overflow axes and the scroll viewport boundary

Scene layout now computes a visible (including unspecified) overflow axis as
`auto` when the other axis is hidden/auto/scroll, matching CSS Overflow 3 section
3.1. The resolved layout feeds scrolling, wheel routing, and hit testing; authored
state remains unchanged. Six shared fixtures cover both-visible, each mixed
orientation, scroll/auto/hidden, an unspecified axis, and resetting to visible.
Before the fix, the visible/hidden case failed to scroll horizontally (0 instead
of 20). Both the CPU renderer and the existing retained-DOM browser suite now
pass these fixtures.

A separate decoded-image pixel regression demonstrated that children painted over
the scroll container's border. A shared padding-box rectangle now defines scroll
metrics, descendant hit clipping, and descendant paint clipping. The regression
checks a black border pixel, rejects a child click on that border, and accepts an
interior click. Rounded overflow corners remain outstanding; this is proof of the
rectangular border boundary, not full rounded clipping or scrollbar conformance.

Verification: 88 renderer tests, 1,785 assertions, full typecheck, targeted lint,
and the retained-DOM browser suite passed. Specification reference:
https://www.w3.org/TR/css-overflow-3/#overflow-properties
The full headless calculator matrix also passed all 16 scenarios; artifacts are
in `/private/tmp/yore-overflow-calc`. The light/1× arithmetic result was inspected
and includes the frame, display, complete keypad, and result 9.

### Rounded overflow clipping and input

Skia descendant painting now clips to a rounded padding box. Border thickness is
subtracted per axis from the clamped outer radius. Hit testing uses the same
rounded geometry for clipped ancestors and the rounded border edge for the
candidate itself, so invisible corner regions no longer accept child input.
Removing the radius restores rectangular painting and input.

Evidence: a real decoded-image fixture verifies the corner reveals the surface
background, corner clicks are rejected, interior clicks succeed, and clearing
the radius restores the corner pixel and click. A second fixture is shared by
Skia and the browser: a 20 × 20 container with radius 10 and border 2 rejects the
outer corner, inner curved corner, and border point, while accepting two interior
points. The browser check uses native `elementFromPoint` followed by click
dispatch; it establishes hit geometry, not trusted pointer gesture behavior.

All 90 renderer tests (1,795 assertions), full typecheck, targeted lint, and the
retained-DOM browser suite passed. Extreme asymmetric borders whose inner curves
cross opposite edges remain unverified; scrollbar painting/input, broader text
and grid conformance, and the later integration milestones remain outstanding.
Reference: https://www.w3.org/TR/css-backgrounds-3/#corner-shaping

### Browser-host service reuse and multi-root surface composition

Extracted `createBrowserUiServices` from the DOM environment factory. It owns
browser geometry/DPR and preference observation, scheduling, asset requests,
keyboard dispatch, and cleanup. Renderer hosts must supply font readiness and
keyboard sample translation explicitly. The DOM environment supplies its existing
DOM font and key-context bindings; there is no ambient renderer selection.
This lets the future canvas host provide Skia font readiness and semantic key
context while reusing browser service ownership. The existing retained-DOM suite,
including its 21 explicit environment checks, passed after the extraction.

Added `SkiaWidgetRenderer.drawSurface(target, trees)` for explicit back-to-front
composition. It validates shared surface/engine/scale, lays out each root, clears
once, paints visible roots in host order, and presents once. Existing single-root
`draw` delegates to it. A real CPU pixel test verifies lower-root preservation,
overlap order, raising by reordering, hiding, empty-surface clearing, and rejection
of mismatched presentation scale. This does not yet supply stacking policy, input
routing across roots, or the browser canvas host itself.
Final verification for this checkpoint: 91 renderer tests (1,802 assertions), full
typecheck, targeted lint, and all 16 headless calculator scenarios passed. The
calculator artifacts are in `/private/tmp/yore-composition-calc`. The next host
integration must still create/recreate the browser canvas presentation surface,
forward native pointer/wheel/key samples, invalidate on retained updates, and own
resize, asset/font readiness, and teardown; these are not claimed complete here.

### Initial live browser canvas host

Added `createCanvasUiEnvironment(canvas, { kit, fonts, presentation })`. Engine and
font bytes are explicitly provided by the browser bootstrap. The host owns Skia
text and canvas-surface lifetime, backing dimensions at target DPR, geometry and
preference subscriptions, coalesced frame invalidation, image asset access,
native pointer/capture and wheel samples, and keyboard dispatch. Automatic mode
uses CanvasKit's GPU surface factory (whose documented fallback is software);
software mode explicitly selects CPU presentation. The same renderer remains in
the headless calculator harness.

This is an explicit single-root presentation host. It rejects a second mount;
desktop stacking and cross-root input are still required by the plan. Editing,
IME/accessibility, complete keyboard metadata/keyup translation, context-loss
recovery, and full native pointer consumption also remain unfinished. Do not
interpret the host as completed desktop integration or capability parity.

The real Calc is mounted by `scripts/e2e/fixtures/canvas-host.mjs`. Real browser
keyboard input 7 + 2 Enter produced 9; native pointer activation of Clear produced
0. Resizing the CSS target from 320 to 360 updated the backing surface; keyboard
input continued afterward. The existing retained-DOM suite runs this for software
and automatic presentation, checks environment/root cleanup and restoration of
native tabindex/touch-action, then runs its prior DOM checks. Automatic-mode
success does not independently prove hardware GPU use. Captures wait two animation
frames so state assertions are followed by presented-pixel inspection.

Full typecheck and 91 renderer tests (1,802 assertions) passed. The initial live
capture `/private/tmp/yore-browser-canvas-calc.png` was inspected for frame,
display 9, and complete keypad. Browser-suite captures are
`/tmp/yore-canvas-host-software.png` and `/tmp/yore-canvas-host-auto.png`.
The final browser suite passed. Both software and automatic captures were
inspected after presentation, including enlarged display crops: each shows 3
after the post-resize key input, confirming the new frame reached the canvas.

### Complete keyboard samples and independent browser targets

Added value-shaped `SkiaKeySample` and `keySample()`. Focused controls receive
both down and up events with key, physical code, keyCode, location, repeat,
composition, and modifiers intact. The existing `key()` helper remains a simple
down-sample convenience for headless callers. Default focus traversal, frame
shortcuts, and activation only run for non-composing keydown. Event consumption
is preserved for either transition, and disposal inside a key callback prevents
subsequent default actions from touching the released scene. This does not claim
IME text editing or native button Space-key timing parity.

The canvas browser host forwards the full sample instead of reconstructing a
keydown from only its logical key. CPU tests verify metadata, keyup delivery,
composition suppression, consumption, and callback-driven disposal. The browser
suite asserts real Digit3 down/up metadata on the focused calculator control in
both presentation modes.

The browser suite additionally mounts two simultaneous software canvas targets,
focuses them independently, verifies separate values 1 and 2, disposes the first,
and verifies the surviving host accepts 3 to produce 23. This proves separate
environment keyboard/lifetime ownership; it is not multi-window policy within a
single surface. Both this suite and the existing retained-DOM checks passed.
Full typecheck, targeted lint, and 93 renderer tests (1,814 assertions) passed.

### Repository-wide verification and GPU context restoration

Full repository verification passed: lint, format check (after formatting
`skia-images.test.ts`), and 2,854 tests with 25,566 assertions across 437 files.
These full-suite results precede the context-listener addition below; that change
was checked with full typecheck, targeted lint, and the real browser suite.

The canvas host now opts into WebGL restoration, cancels pending presentation
while the context is lost, and recreates its surface before drawing after
restoration. The browser test uses the real `WEBGL_lose_context` extension,
restores it, enters another digit, and captures the resulting frame. The final
capture `/tmp/yore-canvas-host-auto.png` was inspected: the frame, full keypad,
and updated display 34 are visible. This proves WebGL recovery in the test
browser, not hardware-GPU identity or all device-loss situations.

Follow-up required: inspecting the vendored `MakeWebGLCanvasSurface` implementation
revealed that failed GPU-surface creation can clone/replace the supplied canvas;
failed WebGL context creation can throw instead of falling back. Our host retains
its original canvas reference, so that vendor helper is not a sufficient fallback
contract. Surface selection/presentation must be owned explicitly by our browser
adapter, preserving the input canvas and cleaning up failed GPU resources. The
successful automatic-mode tests do not prove the failure path. This remains an
active implementation gap, not accepted fallback behavior.

### Explicit presentation ownership and verified GPU fallback

Replaced the cloning CanvasKit convenience helper with `createCanvasPresentation`.
The stable host canvas owns a 2D presentation context; a private backing canvas
owns either an explicitly created WebGL/GrDirectContext/surface or a software
surface. Each rendered frame is copied to the host canvas. Failed GPU acquisition
or surface creation releases acquired GPU resources and uses a fresh software
backing, avoiding the browser prohibition on changing a canvas's context type.
Disposal owns the backing surface, GrDirectContext, WebGL handle, and listeners.
Context loss/restoration listeners now follow the actual GPU backing canvas.

This deliberately adds a frame copy. Performance of large surfaces and a future
zero-copy presentation path remain to be evaluated; the current behavior favors
explicit ownership and reliable fallback without replacing the input element.

Browser evidence: software, automatic GPU, injected throwing context creation,
and injected null GPU surface creation all passed real calculator key/pointer,
resize, and disposal checks. Failure paths verify the original canvas remains
connected and failed GPU handles are released. Every software backing pixel is
compared with the presented canvas (zero differences). The WebGL context-loss
extension test still passes and shows the post-restoration display 34. Captures
for both fallback paths and GPU restoration were inspected. Titlebar stripe
appearance differs from an earlier capture; exact software copy equality rules
out pixel loss in the copy, but broader frame-style visual conformance still
needs investigation and is not claimed complete.

Full typecheck, targeted lint, and the existing retained-DOM browser suite passed.
The browser suite still verifies independent canvas environments and all prior
DOM contracts. This closes the identified element-replacement fallback gap;
full desktop hosting and the other plan milestones remain unfinished.

### Titlebar capture discrepancy resolved

The missing stripe gradient was caused by the browser test's CanvasKit wrapper:
object spread dropped non-enumerable native getters, including `WHITE`. The real
headless renderer still painted stripes, and the browser semantic frame remained
active with its authored gradient intact. The fixture now inherits the native
API and overrides only the surface-creation methods needed for instrumentation
and injected failures. No production painter workaround was added.

The existing browser suite now asserts that adjacent stripe rows differ in all
four presentation modes. GPU/restoration and forced-fallback captures were
inspected again and show the restored titlebar stripes, full keypad, and expected
displays. All browser contracts, exact software-copy comparisons, context recovery,
resource cleanup checks, targeted lint, and repository format check passed. This
resolves the specific visual uncertainty recorded above; it does not establish
full widget-gallery or desktop visual conformance.

### Space-key activation timing and cancellation

Skia now tracks keyboard-armed buttons separately from pointer presses. Space
keydown arms the focused button and exposes its pressed appearance; repeats do
not activate it. Space keyup clears the armed state and activates only when the
same eligible button is still focused and the event was not consumed. Focus
changes, disabling/removal, frame deactivation, unmount, and native canvas blur
cancel the armed state. Default Enter/Space activation is limited to buttons;
programmatically focusing a generic container does not synthesize a click.

CPU tests verify down/up timing, repeats, focus changes, disabling, consumed
keyup, and cleared state. Real browser tests focus Calc's Clear button, enter 5,
hold Space (still 5), and release (0), in all four presentation/fallback modes.
A two-canvas test leaves and returns to the first canvas while Space is held and
verifies release does not activate its formerly armed Clear button. Browser
redraw scheduling also runs after unconsumed key events so cancellation is
painted. Full browser suite, full typecheck, targeted lint, 94 renderer tests
(1,824 assertions), and all 16 headless calculator scenarios passed.

### Shared named icon assets

Moved the 236-name icon asset map out of embedded CSS into the browser-free
`icon-assets.ts`. The DOM stylesheet now generates mask rules from those values,
and the icon contract gate validates the same map. Paths remain application-root
relative values; browser URL resolution stays in the existing stylesheet adapter.
TIC-80 and WASM-4 retain luminance masking. A duplicate identical delete-icon rule
is represented once.

Evidence: every name/path pair was compared with HEAD and all 236 matched. The
browser suite checks all 236 generated CSSOM rules against their absolute local
asset URLs and checks the special luminance modes, then runs the existing icon
and widget interactions. Full typecheck, targeted lint, the icon contract gate,
and the browser suite passed.

This is the source-of-truth prerequisite, not completed Skia icon rendering.
Inspection of the 235 distinct SVG assets found 308 paths, 22 polygons, 70
rectangles, 3 lines, 2 groups, and one clipping definition; attributes include
stroke, fill rules, rounded rectangles, and opacity. The Skia lowering must
preserve those features and the two luminance masks rather than treating every
asset as an unstyled path. Composite glyph layout remains a separate pending
part of the agreed scope.

### Compiled vector icons and retained Icon rendering

Added a strict offline SVG compiler and generated browser-free geometry for all
235 distinct assets behind the 236-name map. The compiler handles the inspected
paths, polygons, rectangles (including rounded corners), lines, inherited paint,
strokes, opacity, fill rules, and clipping. It rejects unimplemented elements,
attributes, colors, or enum values. The icon contract gate regenerates/checks the
output so asset edits cannot silently leave stale vectors. Run
`bun scripts/renderer/build-icon-vectors.mjs` to regenerate.

`SkiaIcons` owns cached native paths and paints centered/contained icon masks.
Alpha masks retain source coverage; TIC-80 and WASM-4 use a luminance filter before
applying the inherited tint. The renderer now paints retained `Icon` nodes,
releases path resources on unmount, and shares em size/flex defaults with the DOM
stylesheet. Changing icon name or font size updates retained painting/geometry.

Evidence: all 236 names produce pixels, native paths are released, TIC-80's black
interior remains transparent, and WASM-4's opaque/stroked and 55%-opacity regions
have expected RGBA values. A mounted Icon test checks em dimensions, inherited
red tint, and name/size updates. The full renderer suite passed 97 tests (2,071
assertions), and the existing browser regression suite passed. A generated CPU
atlas `/private/tmp/yore-icon-vectors.png` was inspected. The all-icon smoke test
and atlas do not establish exact browser pixel parity for every shape; that
comparison, composite Glyph layout, and broader widget gallery acceptance remain
outstanding.

### Vector composite Glyph layers

Shared glyph defaults and geometry now define the explicit box, base icon,
centered/downward-biased inside icon, and bottom-right overlay. DOM CSS reads the
same defaults. Skia composes the vector layers, applies base tint/inherited color,
and uses the browser's four sequential directional drop shadows for the overlay
halo. Retained metric changes update box and layer geometry. The stale CSS comment
claiming a 60% inside default was corrected to the actual 45% value.

The shared fixture (folder + inside mail + play overlay) has matching DOM/Skia
layer geometry, including fractional defaults. Both backends were checked after
changing box/icon/overlay metrics and setting inside size to zero. The CPU image
`/private/tmp/yore-composite-glyph.png` was inspected. Full browser suite, targeted
lint, and 98 renderer tests (2,087 assertions) passed.

Raster glyph treatments, alias/shared/syncing badges, and synchronization
animation are still unsupported by this Skia branch and fail explicitly. The
vector fixture does not establish those capabilities or complete halo pixel
parity. They remain part of the planned Glyph work, not optional omissions.

### Raster Glyphs and blueprint filter parity

Glyph image sources now use the renderer-owned image loader with replacement,
cancellation, error, and disposal behavior. Image-source precedence matches DOM
(img, then avatarImg, then fileImg); raster content fills the glyph slot with
contain sizing and nearest-neighbor sampling. Blueprint matrices are generated
from `img/filters.svg`, checked for staleness by the icon gate, and selected from
the explicit target color scheme. The canvas host and headless Calc host supply
that scheme. Vector layers are suppressed when a raster source is selected.

Pixel comparison uncovered an existing browser bug: `img/filters.svg` contained
`--c-fg` inside an XML comment, invalidating the entire SVG document. The browser
therefore left blueprint glyphs in full color despite a computed filter URL.
The comment is corrected, and matrix generation now validates the entire XML
before extracting values. A browser reload was needed to discard the cached
invalid filter document during manual verification.

CPU tests cover full-slot sizing, source precedence/replacement, resource release,
failed sources, and both blueprint schemes. The existing browser suite decodes
actual screenshots and compares avatar/file/light-blueprint/dark-blueprint pixels
with the CPU expectations (at most one channel rounding unit). All four pass.
The corrected dark result was inspected in
`/private/tmp/yore-blueprint-fixed-detail.png`; the original red source now renders
as the expected blue tint. Full typecheck, targeted lint, icon/vector/filter gates,
100 renderer tests (2,103 assertions), and the browser regression suite passed.
Modifier badges and syncing animation remain pending Glyph requirements.

### Glyph modifier badge checkpoint

Skia now paints alias/shared badge chrome and vector symbols using shared badge
geometry and theme colors. The existing alias arrow is extracted into owned SVG
assets, and both renderers use the same asset definitions. Alias retains
precedence over syncing/shared flags. Syncing without alias still reports an
explicit unsupported-animation error.

The five focused Skia icon tests pass (271 assertions), including alias badge
placement, modifier precedence, and exact light/dark symbol pixels. The retained
DOM browser suite now checks the same alias pixels from decoded screenshots;
the full suite passes. Full typecheck also passes. These checks establish the
sampled alias symbol colors; they do not establish complete badge pixel parity.
Shared badge overlap ordering, full border/halo comparisons, and syncing
animation remain open before calling modifier support complete.

### Shared badge overlap and syncing animation

Native screenshot evidence confirms that shared badge chrome covers raster glyph
content at the sampled overlap pixel. The browser regression asserts that native
ordering, and CPU tests verify the matching light/dark window-color pixels while
checking adjacent raster pixels remain intact.

Skia syncing badges now rotate around the symbol center using an explicit host
clock. The 1,200 ms period is shared with the DOM CSS definition. CPU hosts must
supply `SkiaTarget.clock` when rendering animated glyphs; missing or non-finite
time fails explicitly. The canvas host supplies its environment scheduler and
requests another frame only while its visible tree reports painted animations.
Removing syncing, hiding the glyph, or disposing releases animation state.

Deterministic CPU tests cover rotation at 300 ms, return to the initial pixels at
1,200 ms, stopping/restarting, hiding/showing, disposal, and missing-clock failure.
The existing browser suite verifies changing canvas pixels without external
input and that frame delivery stops after syncing is cleared. That suite passes,
as do full typecheck, targeted lint, and 104 renderer tests (2,124 assertions).
A manual live canvas screenshot was inspected at
`/private/tmp/yore-syncing-glyph.png`, then the temporary fixture was removed.
A fresh browser-free 2x Calc arithmetic run produced display `3` at
`/private/tmp/yore-glyph-animation-calc`.

This is not complete animation conformance: exact DOM/Skia rotated-edge pixel
comparison, visibility-hidden versus display-none timing, and animation phase
through window minimization/context loss still need dedicated evidence. The
broader toolkit, desktop, capability, and native-host milestones remain open.

### 2D paint transforms and measured bounds

Skia now applies translation, scaling, and Z rotation around explicit/default
origins. Percent translation resolves against the widget's own border dimensions;
other lengths use the existing host metrics. The shared affine representation
feeds painting, inverse hit testing through transformed ancestors, and visual
bounds. Singular transforms do not receive pointer hits. Nonzero Y-axis rotation
remains an explicit unsupported feature.

The browser fixture exposed a prior contract gap: `measure`/`rect()` returns the
transformed visual bounds, whereas `measure-layout` returns the original layout
box. Skia now distinguishes them, and pointer/wheel/outside-press bounds use the
visual box. Internal layout/frame geometry retains the untransformed measurement.

A shared nested-transform fixture verifies native and Skia pixels, actual pointer
clicks, visual/layout measurements, ancestor overflow clipping, and zero-scale
hit exclusion. Separate math tests cover percentage translation, nonuniform
scale/rotation order, centered origins, reflections, inverse coordinates, and
invalid/unsupported transforms. The existing browser suite passes; 107 renderer
tests (2,144 assertions), full typecheck, and targeted lint pass. Both fixture
images were inspected: `/private/tmp/yore-transforms-browser.png` and
`/private/tmp/yore-transforms-skia.png`. The blue parent/red rotated child agree;
the host backgrounds intentionally differ. A fresh headless Calc 2x arithmetic
run still renders `3` at `/private/tmp/yore-transform-calc`.

Remaining transform work includes Y-axis rotation, motion interpolation,
transformed overflow extents/scroll-into-view, and broader stacking/containing-block
conformance. This checkpoint does not establish the complete toolkit paint contract
or complete the broader implementation plan.

### Transformed scroll geometry

Scroll extents now project descendant bounds into each scroll container's local
coordinate space. They retain the pre-transform extent as well as transformed
overflow, so moving content upward does not incorrectly shrink its scroll range.
The container's own transform is excluded from its local scroll units.
`scroll-into-view` aligns the projected target rather than its untransformed box.
Visual measurement uses the same projection helper.

Four shared native/CPU fixtures cover positive translation, negative translation,
a scaled scroll container, and nested translations. They verify scroll height,
nearest alignment, resulting visual position, maximum offset, and range stability
after scrolling. The full retained browser suite and full typecheck pass; 108
renderer tests pass (2,164 assertions), as does targeted lint. The scaled-host
case was visually compared in `/private/tmp/yore-transformed-scroll-browser.png`
and `/private/tmp/yore-transformed-scroll-skia.png`: the 40px red target is fully
revealed against the lower edge of the 80px visual viewport. The temporary native
fixture was removed afterward.

Rotated scroll containers, fractional extent rounding, transformed padding-edge
cases, and combinations with sticky/fixed descendants still need conformance
evidence. These results establish the tested transform/scroll cases, not full
CSS overflow conformance or completion of the larger plan.

### Radial gradients and zero-width borders

Skia now paints circular and elliptical radial gradients using CSS farthest-corner
sizing, authored centers, and the padding box as the background positioning area.
Stop normalization fills omitted runs, clamps decreasing positions, handles stops
beyond 100%, and interpolates the color at radius zero when stops begin negative.
Interpolation uses premultiplied alpha. Native shaders are released after paint.

Three shared native/CPU fixtures cover a circle, an off-center ellipse fading
from opaque red to transparent blue, and a bordered circle. Sampled pixels pass
in both backends. All pixels in the three 80x40 PNG pairs differ by at most one
channel value; mean channel differences are approximately 0.186, 0.064, and 0.159.
Images `/private/tmp/yore-radial-{circle,ellipse-alpha,circle-border}.png` and their
`yore-radial-skia-*` counterparts were inspected.

That comparison exposed a separate bug: Skia interprets zero-width strokes as
hairlines, while CSS omits zero-width borders. The border painter now skips
nonpositive widths; an edge-pixel check prevents the hairline from returning.

Full typecheck, the retained browser suite, targeted lint, and 112 renderer tests
(2,207 assertions) pass. Fresh headless Calc 2x arithmetic produces `3` at
`/private/tmp/yore-radial-calc`. Missing-stop/negative-stop behavior has unit evidence;
full native pixel comparison for those extended stop cases remains pending.
Multiple background-image precedence and the complete recipe/paint inventory
also remain open; this does not complete the broader toolkit or desktop work.

### Inset shadows

Skia now paints inset shadows above the background and below content, clipped to
the padding edge. Offset and spread determine the inner hole; rounded padding
geometry supplies the clip and hole radii. Multiple inset shadows paint in reverse
list order so the first remains on top, matching CSS. Outer shadows remain behind
the background. Temporary native paints and blur filters are released.

Shared native/CPU fixtures cover offset, spread, overlapping shadow order, and
blur. Complete offset/spread/stacked PNG comparisons are pixel-exact. The blur
fixture has a maximum channel difference of 9 and mean difference about 0.947;
its shape was visually inspected and its transition pixels are tested with a
10-channel tolerance. This is an acknowledged rasterization difference, not an
exact-parity claim. The fixtures are at `/private/tmp/yore-inset-*.png` and
`/private/tmp/yore-inset-skia-*.png`.

Validation: 113 renderer tests (2,263 assertions), retained browser suite, full
typecheck, full lint, and full formatting checks pass. The entire repository test
suite also passes: 2,874 tests, 26,015 assertions, 443 files. A fresh headless Calc
2x arithmetic run produces `3` at `/private/tmp/yore-inset-calc`.

Rounded/asymmetric inset geometry, negative spread, collapsed holes, transformed
blur, and additional blur radii still need native pixel conformance coverage.
The broader widget, desktop, capability, and native-host milestones remain open.

### Checkbox interaction and initial rendering

Checkboxes now participate in Skia pointer targeting, focus/tab traversal, Space
activation on key release, and programmatic activation. Enter does not toggle.
Cancelled presses restore the previous retained checked state without a change
event. Disabled controls cannot activate. Renderer change events update the
existing widget control state; CheckControl synchronizes checked semantics in
`updateControlFromRenderer`, before capture/bubble callbacks, even when change
propagation is stopped. App-specific bindings are unchanged.

The checkbox size, mark size, gap, border opacities, disabled treatment, and focus
outline now have shared constants used by native CSS and Skia. Bare controls have
14px intrinsic geometry; compound labels reserve space for chrome and text. The
painter renders the checked mark and matches the native rule that only unchecked
disabled controls are dimmed.

Shared fixtures exercise bare and labeled controls through headless Skia, native
DOM, and the live canvas host. Tests verify label clicks, state/semantics, disabled
behavior, Space down/up, Enter, cancellation, and synchronization before capture
handlers. With identical explicit typography, geometry agrees within one pixel.
The checkbox chrome PNG comparison is exact when checked and differs by at most
one channel value unchecked. Full label images have text-antialiasing differences
(maximum channel delta 102; mean about 0.53). Native and CPU images were inspected
at `/private/tmp/yore-checkbox-{initial,checked}.png` and
`/private/tmp/yore-checkbox-skia-{initial,checked}.png`; the live canvas checked
image was also inspected at `/private/tmp/yore-checkbox-canvas-checked.png`.

Validation: 118 renderer tests (2,286 assertions), widget-kernel tests, retained
browser suite, full typecheck, targeted lint/formatting, and a fresh headless Calc
2x arithmetic run pass. Calc output is `/private/tmp/yore-checkbox-calc`.
Radio-group behavior/rendering, checkmark motion, compound-label alignment under
all flex refinements, event-order edge cases, and broader control conformance
remain open. This is initial checkbox support, not completion of milestone 2.

### Radio selection, synchronization, and keyboard ownership

Radios now have circular Skia chrome and selection marks, pointer/Space
activation, arrow navigation with wrapping and disabled-peer skipping, and one
Tab stop per named group. Selecting an already checked radio does not emit a
redundant change. Cancelled presses restore the previous selection. Programmatic
selection and initial multiple-checked normalization synchronize peer control
and semantic state without delivering public change events for those peers.

The renderer protocol carries a dedicated `checked-state` synchronization event.
The kernel buffers initial synchronization until mounting succeeds and ownership
is attached; a failed mount leaves authored state intact for retry. DOM groups
follow native root/form/name scope. Skia groups currently follow retained-tree
scope, so cross-root grouping still needs a shared policy before desktop parity
can be claimed.

The live canvas fixture exposed a separate input bug: the desktop's global
capture handler consumed arrow keys before the canvas handler received them.
Browser UI environments now offer a key to its closest registered local owner
first, deliver it once, and fall back to the global keyboard stack when unhandled.
The browser contract checks precedence, fallback, and disposal. Other legacy
global keyboard listeners still require the broader desktop integration audit.

Shared DOM, live canvas, and CPU fixtures cover selection, programmatic changes,
cancellation, initial normalization, navigation, and checked semantics. Native
and CPU radio images were inspected at `/private/tmp/yore-radio-dom.png` and
`/private/tmp/yore-radio-skia.png`. Geometry and selection agree; circular edges
have antialiasing differences (maximum channel delta 65, mean about 0.646 over
the 80px square fixture). CPU tests also verify repaint and checked-disabled marks.

Validation before the final mount buffer: full repository suite passed 2,884
tests with 26,060 assertions across 446 files, and the retained browser suite
passed with shared CanvasKit fixture initialization. After the buffer and its
failure regression, 26 targeted tests pass with 114 assertions; full typecheck,
full lint, and targeted formatting pass. The final retained browser rerun also
passes. A fresh browser-free Calc 2x arithmetic run produces `3`, with its image
inspected at `/private/tmp/yore-radio-calc/result.png`.
This does not complete milestone 2: text entry,
remaining controls, broader layout/paint conformance, desktop policy, explicit
domain capabilities, and native hosting remain open.

### Slider numeric contract and native assignment ordering

Slider inspection found a confirmed DOM dependency: `applyControl` assigned the
value before min/max/step. Mounting a slider at 500 with maximum 1000 therefore
produced native value 100 while retained state remained 500. The running browser
reproduced this mismatch before reloading the fix. Constraints now precede value
assignment, including updates that change both range and value.

`slider-state.ts` supplies renderer-neutral defaults, clamping, step alignment,
and positive-direction tie breaking. Decimal arithmetic uses integer coefficients
so decimal endpoints are not dropped by binary division and large integers are
not rounded to an arbitrary significant-digit limit. This follows the numeric
range rules in the [HTML input specification](https://html.spec.whatwg.org/multipage/input.html#range-state-(type=range));
it does not claim all native input features or keyboard behavior.

The Slider widget normalizes authored updates before mounting/patching and keeps
valueNow/valueMin/valueMax semantics synchronized. Renderer input updates those
semantics before capture handlers, including when propagation is stopped.
Programmatic normalization emits no input event. Inspected production callers
include speech rate/delay, camera detail, Slide paint size, and Amp volume.

Thirteen browser comparisons cover the shared numeric result against native
range inputs, including decimal steps, invalid values, reversed bounds, large
integers, and tiny steps. The DOM fixture also verifies mounting and changing
range/value together and checks that no input event is manufactured. Targeted
widget/kernel suite: 110 tests, 315 assertions, 39 files. Full typecheck and lint
pass, as do targeted formatting and the retained browser regression suite.

This is the numeric foundation for slider support. Skia slider painting, pointer
dragging, keyboard behavior, transformed input, and lifecycle cancellation still
need implementation and conformance fixtures; the broader plan remains active.

### Slider geometry and initial paint

Native CSS and Skia share slider dimensions, margin, and chrome opacities through
`slider-defaults.ts`. The native intrinsic width is now explicit (129px), matching
the inspected Chromium reference. Skia lays out the 18px control, paints its 4px
track and 10×14px thumb, and dims disabled controls. Authored layout still overrides
the defaults. Thumb placement uses the shared normalized range value.

The shared fixture covers minimum, midpoint, maximum, and disabled midpoint.
Native geometry agrees exactly: left margin 4px, width 129px, height 18px, and
26px row intervals. Pixel inspection exposed that native thumb travel uses the
track's inner width, including its one-pixel border inset; correcting that makes
the complete 160×104 native/CPU comparison differ by at most one channel value
(mean 0.00637). Native light-theme and CPU images were inspected at
`/private/tmp/yore-slider-native-light-page.png` and `/private/tmp/yore-slider-skia.png`.
The live canvas fixture was also constructed and inspected.

Validation: 123 renderer tests pass (2,311 assertions) before the final two
endpoint assertions; the final slider test passes with 10 assertions, including
thumb repaint after a programmatic value change.
Typecheck, lint, formatting, and the browser suite with native slider geometry
pass. The final browser run including the canvas fixture also passes.
Its cropped DOM/CPU and DOM/live-canvas pairs both have maximum channel delta 1
and mean delta 0.01208 (`/private/tmp/yore-slider-{dom,skia,canvas}.png`).
Slider dragging, keyboard defaults, focus/hover conformance, fractional geometry,
and alternate orientations remain unfinished. This is initial slider paint, not
completion of its interaction contract or the broader renderer plan.

### Slider keyboard interaction

Skia sliders now participate in Tab traversal and handle arrows, Home/End, and
PageUp/PageDown. Keys step or clamp through the shared range normalization;
unchanged endpoint values emit no redundant input/change. Widget key handlers
can prevent the default operation. Window key handlers receive `inLocalControl`
for a focused slider. Input is dispatched before change, and widget numeric
semantics are synchronized before input capture callbacks. Disposal from input
prevents a stale trailing change event.

Headless tests cover event ordering, bounds, disabled focus traversal, cancellation,
decimal endpoints, overflow during stepping, and disposal. The renderer suite
passes 125 tests with 2,329 assertions before the last decimal/overflow test;
the final slider file passes 4 tests with 28 assertions. Lint and full typecheck
pass. The browser suite passes identical trusted-key sequences against DOM and
canvas fixtures, including prevent-default behavior.

That comparison initially failed for canvas with no input events. A direct probe
showed semantic focus still left native focus on BODY. The canvas host now bridges
successful semantic focus/blur commands to native canvas focus/blur, guarded by
root lifecycle and focus ownership. After reloading, the same probe reports CANVAS
as active and a real ArrowRight changes the slider. The full browser rerun with
this host correction passes.
The keyboard-updated screenshot at `/private/tmp/yore-slider-key-canvas.png`
was inspected: Skia paints the thumb focus ring, but the browser additionally
outlines the complete canvas. Host focus presentation still needs reconciliation;
the keyboard-delivery fix does not establish focus-ring parity.

Pointer dragging, slider-specific capture cancellation, modifier/orientation
keyboard conformance, and focus/hover timing still need work. This does not
complete slider support or the broader plan.

### Slider semantic input cutover (in progress)

Slider numeric authority now lives in `sdk/gui/internal/slider-model.ts`, and mounted
value projection, input/change ordering, commit baselines, pointer capture, key
defaults, and stale-operation correlation are GUI-owned. DOM and Skia implement
the required mechanical projection and native-observation hooks; the old
renderer-side numeric authority and Slider fallback paths have been removed.

Focused shared, DOM, and Skia acceptance covers native and shared pointer/key
execution, overlap, rollback, detach/reinsert, unavailable geometry, and failed
admission isolation. This cutover remains in progress until the complete browser,
CPU-render, and repository gates pass and the checkpoint is archived.

### Slider pointer interaction

Skia now targets sliders for pointer focus and dragging. Track presses update the
value immediately; thumb presses leave it unchanged until movement. Captured
movement continues beyond the control and clamps at endpoints, emitting input
as the normalized value changes. Release emits one change for a changed value.
Pointer cancellation clears capture without an additional commit. Disable,
detach, and host disposal also cancel the retained drag. Releasing outside clears
hover. Input points are inverse-projected through ancestor transforms before
mapping to a value.

The initial browser comparison found a real mapping difference: the tested track
click selects 51 natively, not 50. Inspection of Chromium's
[slider input implementation](https://chromium.googlesource.com/chromium/src/+/1c2c691d179d9cc4cb80a819759992cb1eec176b/third_party/blink/renderer/core/html/forms/slider_thumb_element.cc)
explains its use of a position relative to the track's outer edge with a travel
distance based on inner width. Native thumb movement also centers on the pointer
instead of retaining the initial grab offset. Skia now follows those behaviors;
the browser rerun tests both the track click and a separate thumb-grab sequence.

Eight headless slider tests pass with 52 assertions, covering input/change order,
outside dragging, cancellation, detach, disable, disposal during input, and a
scaled/translated ancestor. A live canvas drag beyond the host ends at 100; its
image was inspected at `/private/tmp/yore-slider-drag-canvas.png`. The final broad
renderer suite passes 130 tests with 2,357 assertions; typecheck, lint, and
formatting also pass. The final browser rerun passes both renderer sequences
for track clicks, outside dragging, thumb grabs, disabled controls, and keyboard
input, along with the existing retained-renderer regressions.
Touch-specific native cancellation/commit timing, capture transfer, orientation,
and focus presentation remain unverified or unfinished. The overall goal stays
active.

### Canvas focus presentation and native blur

The canvas host now suppresses its native outline while a semantic widget owns
focus. When the canvas itself is focused without a widget, the host outline is
preserved. Only `outline-style` is overridden; its previous value and priority
are restored on loss of widget focus and disposal, preserving outline width,
color, and unrelated host style changes.

Native canvas blur now clears semantic widget focus instead of leaving a stale
focus ring and cancelling only an armed Space key. Programmatic widget refocus
still transfers native keyboard focus back to the canvas.

The browser focus contract passes checks for host-only focus, widget focus,
native blur notifications, refocus, important outline restoration, unrelated
style preservation, and original tabindex restoration. The before image
`/private/tmp/yore-slider-key-canvas.png` and after image
`/private/tmp/yore-slider-focus-after.png` were inspected: the widget ring remains
and the duplicate whole-canvas outline is gone. Typecheck, lint, formatting, and
the full retained browser regression run pass. Window activation,
OS focus changes, and the wider desktop focus policy remain separate unfinished
work.

### Progress state and determinate paint

Progress no longer keeps private value/max copies separate from renderer control
state. All authored control updates normalize the range and value, and getters,
fraction updates, and numeric accessibility semantics use that same state.
Indeterminate values omit valueNow. This fixes direct control updates leaving
currentValue/isIndeterminate stale and makes range semantics available without
a native progress element.

Shared constants supply the retained DOM recipes and Skia with flat/chunky
heights, borders, fill opacity, and chunk spacing. Skia paints determinate flat
bars and repeating chunky fills, clips the final chunk to the value fraction,
and repaints after value changes. Native/CPU fixtures cover empty, half, full,
and chunky half bars. Geometry matches exactly (160px width; 8px flat and 18px
chunky heights). The complete 160×80 image comparison has maximum channel delta
1 and mean 0.01578. Images were inspected at
`/private/tmp/yore-progress-native-page.png` and `/private/tmp/yore-progress-skia.png`.

Validation: 133 renderer/widget tests pass with 2,377 assertions; full typecheck
and lint pass. The browser suite checks both DOM and live canvas geometry plus
native value/max/ARIA synchronization after a maximum change; it passes along
with the existing retained browser regressions. Indeterminate hatching, animation lifecycle, and
determinate width transitions are not yet implemented in Skia. This is initial
determinate Progress support, not completion of the widget or overall plan.
