# Renderer Step 5 remaining audit

> **Superseded for current planning (2026-09-19).** This remains a historical
> evidence inventory. Later integrations closed or changed some listed gaps,
> including the empty explicit-grid defect. Use the
> [2026-09-19 renderer reorientation](renderer-reorientation-20260919.md) before
> selecting new work.

Updated 2026-09-08 from the current preserved worktree. This is the durable
remainder inventory for Step 5 after the Window state implementation. It does
not change the approved scope in
[the correction plan](renderer-correction-plan.md), move neutral modules merely
because they live below `sdk/platform/renderer/`, or mark recovery deferrals as
optional in the full toolkit and desktop milestones.

## Accepted adjacent slice: canvas pointer-leave hover retirement

The canvas host now reports native departure through the narrow
`SkiaWidgetRenderer.pointerLeave(tree, pointerId)` presentation seam. Exact live-tree
and pointer-owner guards clear only renderer hover. The seam performs no routed
pointer delivery, cancel/up, default action, activation, focus, capture, shared
operation, or value transition. Hover observation precedes public callbacks,
delivery capture is re-read after outside-press callbacks, and reentrant newer-
pointer observations survive older tails.

Focused validation passes 61 tests and 312 assertions. Browser evidence in
`/private/tmp/renderer-step5-pointerleave-20260908/EVIDENCE.md` covers actual
leave/re-entry pixels and real mounted Button and Slider continuity. Display and
focus remain unchanged; the leave image is byte-identical to the immutable Step
4 canvas reference. This bounded acceptance does not complete Step 5.

## Accepted adjacent slice: Slider hover and cursor realization

`SLIDER_DEFAULTS` owns separate root `pointer`, disabled-root `not-allowed`,
thumb `pointer`, and active-thumb `grabbing` declarations. Authored paint cursor
retains final precedence for the root/track result. Active grabbing remains a
thumb recipe and is not generalized to the whole control; DOM retains its
WebKit/Mozilla root and thumb selectors.

`SkiaWidgetRenderer` uses stored real-pointer geometry for presentation re-hit,
including disabled controls, while semantic input eligibility remains strict.
Stationary redraw and disabled hover therefore update presentation without
starting an operation, changing focus/value, or synthesizing pointer routing.
The canvas host realizes named and image cursors, restores the exact prior
inline value and priority for geometric null/disposal, and uses total quoted CSS
serialization. Finite hotspots remain native input; invalid/nonfinite hotspots
use the image cursor's mandatory raw declared fallback. No validation throw or
rejected-cursor cache occurs after a semantic commit.

Paired 129x18 DOM/Skia disabled-hover output is RGB-identical. Prior paired
measurements have maximum RGB delta 1 for enabled neutral, disabled neutral,
and authored opacity, and exact enabled-hover pixels. CPU results and geometry
remain stable; 25 of 28 PNGs are byte-identical to Step 4, and the three small
restored-frame glyph deltas match native stationary-pointer hover re-hit. The
declared native thumb selectors and runtime cursor observations are covered,
but OS cursor pixels chosen over a native range thumb are unavailable to the
current browser harness. Evidence, commands, counts, and diagnostic provenance
are in `/private/tmp/renderer-step5-slider-cursor-20260908/EVIDENCE.md`. Earlier
rejected-cursor-cache claims are superseded. This bounded acceptance does not
complete Step 5.

## Accepted adjacent slice: Progress indeterminate presentation

`sdk/gui/internal/progress-model.ts` and `sdk/gui/internal/widgets/progress.ts` retain normalized
determinate/indeterminate value and accessibility ownership without a timer.
`PROGRESS_INDETERMINATE_RECIPE` owns the measured tile, bands, opacity, inner
track, period, and travel. DOM realizes one host-owned inherited phase across
both layers and nested shadow roots. Skia realizes the same phase with a
color-independent alpha-mask tile at the target's live raster scale.

Progress capability admission reads reduced motion and a finite host clock
before mount or insertion. Renderer-private starts follow accepted attachment,
display, and preference lifetimes: determinate, detach/reinsert, layout hide,
whole-tree hide, and reduced-to-animation restart; visibility-hidden and
collapsed-body presentation preserve phase without demanding frames. Reduced
paint is static phase zero and performs no later clock read.

Ten paired DPR 1/DPR 2 normal/chunky comparisons have maximum channel delta 1
or 2. The full colored-parent 160x8 crop has maximum delta 1. Fractional phase,
translation, palette mutation, live scale, scheduler, disposal, and exact
restart coverage pass. Code review confirms cleanup for partially acquired new
raster resources; injected allocation-failure testing remains in the broader
resource audit. The five Calculator CPU scenarios retain all 28 PNGs byte-for-
byte. Counts, commands, pixel tables, and diagnostic provenance are in
`/private/tmp/renderer-step5-progress-20260908/EVIDENCE.md`. This bounded
acceptance does not complete Step 5.

## Verified projection pending raster/focus conformance: Tool, tint, and ghost Buttons

`TOOL_BUTTON_DEFAULTS`, `TINT_BUTTON_DEFAULTS`, and
`GHOST_BUTTON_DEFAULTS` now provide shared layout, paint, disabled appearance,
and precedence for the three recipes. Tool uses mono typography and keeps its
recipe semantic-pressed result distinct from authored selected state. Its
direct-icon disabled background shorthand clears background images after
authored base/focus/parent-hover results, while a later authored selected result
still wins. Tint and Ghost inherit their typography family. Ghost explicitly
owns the production Window-body padding and `.45` disabled opacity, so those
values no longer depend on ambient base CSS. Its shared recipe also retains the
transparent face and pointer cursor. Pointer events remain inherited as in the
original native rule; standalone icon CSS and resource dependencies remain
outside this claim.

DOM and Skia consume these shared records. Final verification covers 218
renderer tests, zero failures, 2,830 assertions, and 44 files; all five CPU
Calculator scenarios pass and all 28 PNGs remain byte-identical to the accepted
Progress checkpoint. Logs are under
`/private/tmp/renderer-step5-button-recipes-verification-20260908` and
`/private/tmp/renderer-step5-button-recipes-cpu-20260908`; full typecheck and
exact five-file format, lint, and diff checks pass in the verification
directory's `*-final.log` files. This family is not complete: Tool/tint/Ghost
focus still depends on unresolved UA/native presentation behavior, and text and
icon raster conformance remains required.

All 17 state pairs in `paired-states.json` verify geometry and default/state
projection: face pixels outside recorded glyph bounds differ by at most one RGB
level. The active-window label-crop comparison is bounded diagnostic evidence,
not full raster parity. `paired-labels.json` in the verification directory
records Tool 210 text-only differing pixels at maximum channel delta 106, Tint
515 pixels including a maximum-delta-1 blue border and text up to 175, and Ghost
258 text-only pixels at maximum delta 96. Typography, icon raster output, and
focus still require conformance work. Production before/after whole-Window
pixels are RGB-identical, and trusted browser coverage verifies that inherited
`pointer-events:none` still excludes Ghost activation.

The inactive-window comparison produced a bounded shared correction:
`FRAME_INACTIVE_OPACITY` supplies the `.92` whole-frame default to the DOM frame
stylesheet and SceneLayout before authored root paint. Native
active/inactive/reactivated and authored-opacity precedence, plus the expected
single inactive CPU image change, are recorded in
`/private/tmp/renderer-step5-inactive-frame-20260908/EVIDENCE.md`.

Generic pointer activation now uses one closed shared eligibility query over a
captured logical retained path. This prevents a disabled Tab, or a disabled
physical child under an enabled generic press owner, from activating or taking
native focus while preserving hover and terminal observations. Kernel dispatch
revalidates generic press capture/bubble callbacks; Skia validates stored down
and current up paths and retires an invalidated arm. Trusted native evidence
under `/private/tmp/renderer-step6-tabs-segmented-native-20260908/after/`
confirms same-lifetime focus retention, disabled pointer rejection, keyboard
skip, one enabled commit, and a positive portaled Tab activation. Specialized
Button/Check/Slider compound-child path parity and coalesced same-batch
lifecycle transitions remain unproven and stay in the input-presentation audit.
The combined frozen GUI/renderer verification is 688 passing tests and 7,798
assertions across 118 files; full typecheck, changed-file lint/format, and diff
check also pass in `/private/tmp/renderer-step6-combined-verification-20260908`.
That directory's `EVIDENCE.md` records the exact commands and provenance. The
retained browser aggregate passes, with raw output in `browser.log`.

Skia passive hover presentation now retains the complete current physical hit
path separately from the activation owner. Named hover paint applies to passive
path members without adding callbacks; direct children receive parent-hover
when their current parent is on that path. Focus-within derives from the current
accepted focus ancestry, including the focused node, and follows same-tree
reparent, hide, leave, release, and disposal. Existing Button/Check/Slider
activation, press, capture, enabled gating, and focus choice remain unchanged.
Focused validation covers 85 tests and 477 assertions. Independent native and
Skia evidence includes the real SeekBar parent-hover consumer, descendant focus,
and a handler-free sortable header in
`/private/tmp/renderer-step6-generic-interaction-facts-20260908/after/EVIDENCE.md`.
This is a same-tree presentation correction. DOM portal ancestry remains native
composed-tree behavior, generic semantic-disabled DIV hover/active differs from
Skia enabled gating, and pressed ancestry is not generalized.

The generic corner prerequisite now permits closed per-corner
`PaintState.radius` values. Shared rounded-box geometry carries them through
paint, clipping, and hit testing. The corrected clip fixture exercises actual
clipping and hit testing; separate SceneLayout/default tests check sibling
topology and authored precedence. This closes the missing shape representation
only; Tabs/Segmented pairing and cross-host edge antialiasing tolerances remain
required evidence.

## Priority 1: recipe and default authority

Button precedence and the Check, Slider, Progress, frame, rich-text, and
document defaults already have shared authorities. CSS that realizes those
values is not duplicate policy. The remaining genuine gaps are identified by
cross-checking the literal recipe block in `sdk/platform/renderer/dom-renderer.ts`
against widget-authored state and generic Skia paint support.

Migrate coherent families rather than individual declarations:

1. Finish typography, icon raster, and focus conformance for the implemented
   Tool, tint, and ghost Button appearances.
2. Tabs and segmented-control base, hover, selected/pressed, and focus results.
3. Verify the implemented Status-bar and sortable data-table header projection
   against native states and Skia output.
4. Throbber busy phase and reduced-motion behavior if the Progress scheduler
   interface also fits it.

The bounded CardTable geometry deletion below removes the proved redundant DOM
literals. Continue to remove or prove redundant literals for other widgets that
already author layout/paint state before adding defaults. Structural
selectors such as first/last segmented-item shape remain renderer realization
unless semantic position becomes an authored fact. Native editing recipes such
as ruled paper require an editing capability decision, not a superficial paint
table entry.

The current Tool/Tint/Ghost assessment finds no actionable Tint baseline
defect. Tool and Ghost VT323 labels plus the `play` icon have matching support
bounds. Tint has a one-row support difference consistent with the measured
0.4 px baseline variance and within the approved 1 logical pixel tolerance.
This evidence does not cover full UA focus behavior, broader font families,
Unicode scripts, shaping, weight/italic fidelity, fallback, or representative
icon assets. Details are in
`/private/tmp/renderer-step6-typography-icon-assessment-20260908/ASSESSMENT.md`.

Yoga realization now keeps logical geometry unrounded by configuring each
layout node with point scale factor zero. Each node owns and disposes its Yoga
configuration, including construction failure cleanup. Skia composition rejects
a stopped tree before reading its released surface or presentation resources.
The measured native title baseline differs by 0.2 logical pixels, within the
current geometry tolerance. Glyph coverage, weight, shaping, fallback, and UA
focus presentation remain open typography work; this bounded geometry change
does not accept those results. The combined bounded source checks and their
superseded diagnostic run are recorded in
`/private/tmp/renderer-step6-combined-geometry-recipes-20260908/EVIDENCE.md`.

Shared defaults and DOM/SceneLayout projection now exist for StatusBar and
data-table header recipes, including sortable hover and authored named-gradient
precedence. Native and Skia evidence verifies the bounded shared layout/paint
authority, including handler-free sortable hover, in
`/private/tmp/renderer-step6-status-header-native-20260908/EVIDENCE.md` and
`/private/tmp/renderer-step6-status-header-skia-pair-20260908/EVIDENCE.md`.
Bare-TH typography, complete DataTable intrinsic layout, label raster output,
keyboard access, and `aria-sort` remain outside this bounded acceptance and in
the corresponding typography/accessibility audits.

Tabs can express their current thin scrollbar through the existing
`PaintState.scrollbar` contract; DOM already realizes that field. Per-corner
radius and first/last sibling context now express pill group shape; full
Tabs/Segmented projection and paired visual evidence remain pending. The
resolver now carries raw `semanticSelected` separately from the existing
combined authored-state `selected` context and `semanticPressed`; pairing must
verify that the distinct selected and pressed selectors remain correct.

LCD shell/bezel/glow/button/brand, playing-card back and felt, icon-grid state
context, taskbar/start, paper Window appearance, and other themed desktop
recipes are deferred from this recovery checkpoint. They remain required by
the full toolkit/desktop plan unless an approved capability matrix explicitly
permits a host to reject them.

- Owner/interface: widget/shared-default owners publish semantic visual data;
  DOM and Skia adapters realize it. Renderer-only mechanics stay private.
- Regression: one resolved Recording snapshot plus paired DOM/Skia evidence per
  migrated family, including every semantic pseudo-state it claims to support.

## Priority 2: layout and typography conformance

### Grid supported subset

The neutral `LayoutState` in `sdk/platform/renderer/types.ts` expresses grid
mode, simple column counts, explicit row/column tracks using current `Length`
units, column subgrid flag, one auto-row track, auto-columns minimum and
auto-fill width, column span, gaps, container alignment/content alignment,
`alignSelf`, dimensions and constraints, padding/margins, overflow, intrinsic
size, and aspect ratio. DOM lowers this subset in `dom-renderer.ts`; Skia/Yoga
lowers it in `sdk/platform/renderer/yoga-layout.ts`.

Existing `skia-grid.test.ts` and `scene-layout.test.ts` coverage includes fixed,
fractional, and content tracks, spans, gaps, implicit placement, nested grids,
auto-fill, intrinsic rows, relayout/disposal, and Calculator's real grid.

- Owner/interface: keep the current typed subset. Do not promise CSS features
  the contract cannot express, including named lines/areas, arbitrary row
  placement, dense placement, `minmax()`, general `repeat()`, row subgrid,
  masonry, or writing-mode placement.
- Regression: DOM-authored geometry fixtures for supported mixed intrinsic
  tracks with spans, min/max constraints and overflow, container/item alignment,
  definite-size percentages/calculated lengths, auto-fill limits, and the
  explicit unsupported column-subgrid path. Match within the existing 1 px
  tolerance.

### Typography

The bounded shaped-text foundation is accepted. `SkiaText` uses one owned
Paragraph authority for measure and paint, conditionally synthesizes italic
from typed slant while preserving real italic faces, validates whole-input
glyph coverage, normalizes only the empty-content width sentinel, admits
native-metric unbreakable overflow, and preserves ellipsis-as-implicit-nowrap.
Focused validation passes 11 tests with 1,114 assertions; parent
text/paragraph/scroll/Calculator validation passes 30 tests with 1,415
assertions. Evidence is in
`/private/tmp/renderer-step6-shaped-text-foundation-20260908/` and
`/private/tmp/renderer-step6-parent-shaped-nowrap-20260908.log`. Paragraph
ellipsis lowering is also accepted: natural single-line intrinsic measurement
and whole-input admission remain, while paint uses native U+2026 at supplied
width and authored alignment under caller clipping. Parent validation passes 40
tests with 2,335 assertions; evidence is in
`/private/tmp/renderer-step6-ellipsis-implementation-20260908/` and
`/private/tmp/renderer-parent-ellipsis-consumer-20260908.log`. The bounded
400–700 weight mapping is confirmed for the two registered core faces in
`/private/tmp/renderer-step6-weight-conformance-20260908/`. Arbitrary
host-supplied/variable weights, preformatted whitespace, emergency breaking,
supported multi-break below-min behavior, and baseline/line-box parity remain
open.

- Owner/interface: publish a renderer capability table before expanding text
  syntax. Preserve browser and Skia shaping as separate realizations.
- Regression: representative supported weight, italic, decoration, alignment,
  line-height, letter-spacing, wrap, and ellipsis fixtures; explicit admission
  tests for unsupported whitespace, breaking, fallback, bidi, and complex-script
  cases. Use measured baseline tolerances rather than blanket pixel equality.

## Priority 3: resources and capability admission

Skia unmount currently disposes scene/layout, images, painter/icon caches, text
resources, and operation/projection ledgers in `skia-renderer.ts`,
`skia-images.ts`, and `skia-text.ts`. DOM tears down capability attachments and
native operation maps in `dom-renderer.ts`. Coverage does not yet prove every
partial mount and stale async completion returns resources to baseline.

- Owner/interface: generate a renderer capability matrix. Required unsupported
  capabilities fail at mount admission; optional operations return a typed
  rejection. Concrete DOM, CanvasKit, and vendor objects remain adapter-private.
- Regression: fault injection for image decode, font creation, painter
  construction, context recreate/loss, stale completion after ID reuse, and
  partial DOM capability realization, with exact resource-count cleanup.
- Required classifications: editable controls in the Canvas environment;
  clipboard absence; rich-text embed kinds; editor, PDF, terminal, media,
  camera, embedded web, and engine leases.

## Accepted bounded Grid auto-fill admission

Both public auto-fill widths now admit only finite positive values before shared
state merge or renderer queue mutation. Explicit `undefined` remains the clear
spelling and omission retains the accepted mode. Defensive DOM and Skia
preflight reads inherited direct-patch values and recursively checks inserted
snapshot subtrees before any batch mutation. Focused validation passes 87 tests
and 635 assertions; a real mounted DOM probe preserves inline serialized layout
state and attachment count through rejected malformed batches and then recovers
with a valid fixed-width mode. Evidence and replay commands are in
`/private/tmp/renderer-step6-grid-autofill-admission-20260908/`, with parent
acceptance in `/private/tmp/renderer-step6-parent-autofill-20260908.log`.

Native Yoga calculated Grid tracks are also accepted at pinned Yoga
`983008479dc44b64503071c9ee8d76c6704ff309`. The grid-only linear representation
preserves percentage coefficients plus point offsets, resolves intrinsic
percentage tracks in the native second sizing pass, clamps negative used sizes,
supports direct row/column/auto-track C/Wasm setters, rejects calculated values
on legacy one-float/minmax paths, and maps standalone `fill` to native 100%.
Native provenance covers 853 tests; combined parent evidence is in
`/private/tmp/renderer-step6-parent-viewport-grid-final-20260908/EVIDENCE.md`.
The bounded native subgrid-row and ordinary-padding integration is accepted on
that pinned source: 10 focused tests with 69 assertions, generated-artifact
verification, 894 native tests, 28 byte-identical Calculator PNGs, and a parent
3,289-test/all-gate run are recorded in
`/private/tmp/parent-yoga-focused-20260913.log`,
`/private/tmp/parent-yoga-generated-20260913.log`,
`/private/tmp/renderer-parent-yoga-native-20260913.log`, and
`/private/tmp/parent-paper-yoga-full-20260913.log`. The exploratory upstream
refresh is not accepted, so the existing pin remains authoritative. The current
empty-grid fast path still measures a no-child grid with one fixed
20px track on each axis and 20px padding as 40x40 rather than the expected
60x60. That defect and general repeat/auto-fit remain open; this is not full
Grid acceptance.

The adjacent bounded Yoga flex private-adapter correction is accepted. The
adapter clears only internal config bit 16 and preserves every other bit; an
exact public-grow fixture corrects 60/30/30 to 180px for each flex child.
Parent verification passes 11 focused tests with 71 assertions, 3,294 full
tests with 31,382 assertions, all four gates, and all 28 Calculator PNGs
byte-identical. This closes the identified flex erratum without widening Grid
acceptance.

The bounded Wayland body-size correction is accepted. Incoming buffer sizing
routes through a boolean private host operation to the exact mounted semantic
Window, with lifecycle, identity, replacement, destruction, maximize, both
resize paths, synchronous reentry, failure, and dedup ownership guarded. The
obsolete native `WindowHandle.setBodySize` hook and legacy frame retry are
deleted. Isolated mounted DOM evidence reaches 333x222 and then 271x149
immediately and remains exact after layout; it covers shell chrome and
WindowBody realization, not a guest buffer, guest interaction, or wider Wayland
conformance. Parent validation passes 3,288 tests with 31,344 assertions across
477 files and all gates. Exact evidence is in
`/private/tmp/renderer-wayland-body-size-candidate-20260913/EVIDENCE.md`.
The temporary private WindowHandle bridge remains migration debt.
Subgrid, broader repeat syntax, auto-fit, and the remaining grid fixtures stay
required.

## Priority 4: remaining Window geometry and style seams

The bounded public geometry seam now admits target-coordinate numeric pixels,
shaped percentages, and reset only. Omitted properties are no-ops; present
`undefined` is the legacy reset spelling and is normalized to `null`. Both
renderers validate a complete patch before mutation, accept negative positions,
reject negative sizes and nonfinite resolved values, and preserve authored
percentages as the containing target changes. DOM percentages use the actual
positioned containing padding box. SceneLayout resolves root percentages from
the renderer's containing metrics while leaving nested percentages relative to
their retained parent. Skia keeps stacking with its multi-window host and
rejects `zIndex` at admission. Focused and trusted native evidence is recorded
in `/private/tmp/renderer-step5-window-geometry-20260908/EVIDENCE.md`.

Mount-time numeric `WindowFrameOptions` now use the same finite/nonnegative-size
admission before GUI construction and before either renderer realizes or
registers a snapshot. Negative positions and intrinsic omissions remain valid;
Skia also validates the selected host target position while preserving its
precedence. Direct DOM and Skia insertion tests reject a later invalid subtree
before an earlier batch patch can mutate the live tree. Evidence is in
`/private/tmp/renderer-step5-window-initial-geometry-20260908/EVIDENCE.md`.
The bounded `set-body-size` contract is accepted. A permanent private host owns
direct-frame sizing, clipping, and public body measurement; the authored inner
retains layout, paint, transforms, children, and the sole semantic identity.
Sizing commits only root width/height and preserves authored body state.
Content-box roots, 1x1 sizing, later resize, collapse, replacement, disposal,
standalone/nested classification, and failure rollback have focused Skia
consumer regressions. A separate native sizing matrix establishes direct-body
host and authored-inner geometry, and the production DOM projection was
inspected. Full parent validation passes 3,262 tests with 30,482 assertions,
lint, format, typecheck, and the browser aggregate; all 28 Calculator PNGs are
byte-identical to the accepted baseline. Evidence is in
`/private/tmp/renderer-window-viewport-final-20260908/` and
`/private/tmp/renderer-step6-parent-viewport-grid-final-20260908/EVIDENCE.md`.

The bounded WindowBody scroll correction is accepted. Authored inner content
owns DOM scroll-to/end commands, offsets, extents, and observations; the outer
remains the frame viewport and body `scrollIntoView` target. A real native
scroll observation, same-frame replacement, detach/disposal, ordinary and
nested ScrollViews, and Skia authored metrics are covered. Parent validation
passes 3,266 tests with 30,787 assertions, all four gates, and the browser
aggregate; evidence is in
`/private/tmp/renderer-window-body-scroll-final-20260908/` and
`/private/tmp/renderer-step6-parent-scroll-shaping-final-20260908/EVIDENCE.md`.
Active paper-frame presentation parity is not established by the inactive
option matrix. The private native
`WindowHandle.frameStyle()` string restoration route
remains outside the public semantic geometry contract and needs its own closed
persistence classification.

The bounded paper-option contract narrowing is accepted. The sole current
variant is `paper?: boolean` from Stickies through semantic construction and
the renderer contract; only the private DOM renderer stamps `skin="paper"`,
and the dead native skin string accessors are deleted. Construction and direct
snapshot admission cover paper, ordinary, and malformed inputs. Parent
validation passes 3,289 tests with 31,353 assertions across 477 files plus all
four gates. Evidence is in
`/private/tmp/renderer-paper-contract-candidate-20260913/EVIDENCE.md`. The light
captures are not pixel-identical, the original browser probe/stdout was not
preserved, and one test predecessor was reconstructed after an omitted freeze;
this acceptance does not establish active paper presentation parity.

The bounded paper visibility/structure correction is accepted. Shared,
restrictive part presentation now removes inactive paper title chrome from
retained layout and semantic eligibility, makes its resize grip transparent
and pointer-ineligible without treating opacity as focus hiding, and omits the
paper collapse control at construction. DOM projection markers and Skia scene
layout consume the same accepted state; rollback restores the prior markers,
and paper color commands no longer select frame structure. The combined tree
passes 3,293 tests with 31,377 assertions plus all four gates; the final focused
run, after three added assertions, passes 45 tests with 206 assertions. Evidence
is in `/private/tmp/renderer-paper-presentation-candidate-20260913/`. This does
not accept paper paint, theme, scrollbar, or pointer-capture parity. The
Window.ts predecessor was reconstructed, contact images show different-note
state examples, and predecessor browser evidence lacks a generic Window
measurement across the full old revision.

- Owner/interface: close the persisted-frame route without reopening public
  arbitrary CSS geometry.
- Regression: active paper presentation and persisted native frame restoration
  including cleanup after failure.

Run's CSS-only hidden collapse control is retired through the accepted closed
`noCollapse` frame option. The shared template omits the control and the Run
stylesheet plus global/per-window delivery paths are deleted. Focused
validation passes 25 tests with 88 assertions; inspected before/after Run crops
retain all frame and body content with only a caret delta. Evidence is in
`/private/tmp/renderer-run-no-collapse-final-20260908/` and parent acceptance is
in `/private/tmp/renderer-parent-no-collapse-20260908.log`. Dead boot-panel
shadow adoption and the zero-caller dialog `styles` option are removed while
the light-DOM boot curtain stylesheet remains globally delivered.

The bounded DOM-owned shadow-base correction is accepted. WindowBody and
Surface isolation roots synchronously adopt the universal layered base and
live rule sheet inside the DOM renderer. The public `appStyles`, `layeredBase`,
WindowFrame stylesheet-resource registry, and Surface style-provider routes
are deleted. Parent validation passes 3,270 tests with 31,285 assertions plus
all four gates and the retained browser aggregate. Standalone bootstrap, later
live-rule insertion, body replacement, and synchronous failure cleanup/retry
are covered. An exact-source same-tree counterfactual on real Folder Sync,
mounted Wayland chrome/canvas, and Droplet-console callers produces
byte-identical unobstructed PNG pairs. It is not full-revision before/after
evidence and does not establish a Wayland guest buffer or interaction.
Evidence is in `/private/tmp/renderer-dom-owned-base-candidate-v2-20260908/`,
`/private/tmp/renderer-dom-owned-base-cascade-ab-20260908/`, and
`/private/tmp/renderer-parent-base-ellipsis-final-20260908/EVIDENCE.md`.

Follow-up audit found no production dynamic style-rule/keyframe caller and a
real residual dependency only for valid recipe-less snapshots whose authored
inline flex overrides the UA hidden rule. The bounded correction is accepted:
mount-local retained `[hidden]` CSS owns that behavior and both document
adopters (`gui-app.ts` and taskbar shell) are deleted, while the accepted
five-sheet shadow tuple is unchanged. Fresh focused recipe-less browser
verification, the retained browser aggregate, exact six-file sources and
hashes, and the coordinated 3,275-test/all-gate result are recorded in
`/private/tmp/renderer-document-live-deletion-accepted-20260913/EVIDENCE.md`.
The original September 8 temporary evidence files were cleaned before final
review; the preserved current hashes exactly match the previously recorded
candidate hashes, but the removed originals cannot be rehashed independently.
This accepts only the bounded document live-sheet deletion. Active paper
presentation remains open.

## Acceptance order

1. Reconcile recipe families with resolved-state and paired-renderer evidence.
2. Add bounded grid and typography conformance fixtures.
3. Close resource/capability admission and cleanup gaps.

Every unit must retain Calculator geometry and the accepted Step 4 evidence.
Step 5 remains in progress until these obligations are either implemented or
explicitly classified by the approved capability matrix. Original milestones
2 through 5 remain pending and required.

The bounded typed retained paper-appearance correction is accepted. It replaces the three DOM-only
paper commands with one owned `windowPaper` value. Admission copies and freezes
concrete RGB palettes before mount or batch mutation, reset is explicit, and
Stickies updates color ID plus palette coherently. DOM realizes isolated custom
properties; Skia consumes the per-tree accent while continuing to read the
host palette for other tokens. Focused validation passes 48 tests with 983
assertions. Matched light/dark predecessor and candidate probes use two ruled
paper Windows at exact geometry and verify isolated update/reset behavior;
candidate evidence is in
`/private/tmp/renderer-paper-appearance-candidate-20260913/` and reconstructed
predecessor evidence is in
`/private/tmp/renderer-paper-appearance-before-browser-20260913/`. Acceptance
remains bounded: Skia still has no `paper-window` or `ruled-note` recipe paint,
and paper chrome/theme/scrollbar parity remains open. The inspected captures
preserve structure and exact computed colors but are not pixel-identical; the
small residual raster differences have no established cause.

The composing-key guard is accepted as a separate bounded correction. Shared
`TextControl` handling now leaves composing Enter and Escape unanswered so the
native input method retains those keys; ordinary Enter and Escape preserve the
existing callbacks and native-default suppression. Recording validation passes
4 tests with 19 assertions, including both `Input` and `TextArea`, and the
synthetic retained-to-DOM probe confirms the routing/default-result distinction.
Evidence is in
`/private/tmp/renderer-text-compose-guard-evidence-20260913.md`; parent replay is
in `/private/tmp/parent-text-compose-guard-20260913.log`. The constructed browser
events are not real OS IME evidence.

The read-only native replacement probe in
`/private/tmp/renderer-native-text-replacement-probe-20260913.md` establishes a
current capability limit rather than an executor implementation. Direct value
assignment and `setRangeText` did not preserve a usable undo entry in the
Chromium fixture, while deprecated `execCommand` did; synthetic composition
plus assignment/blur exposed no cancellation acknowledgment. The dormant text
protocol's composition-cancel and undo-preserve policies remain requirements or
options, not demonstrated host support. A future editing-session seam must
admit only proven policies, initially composition defer where implemented, and
return an explicit unsupported-policy result for cancel/preserve until each
host supplies and tests the required operation and acknowledgment. No editing
session is integrated at this checkpoint. The font work that was staged at
this point is accepted live in the later bounded entry below.

The bounded authored Window geometry slice is accepted. A typed
`WindowFrameAuthoredGeometry` capture now round-trips pixels, percentages,
explicit zero, and `null` host defaults, replacing seven native
`frameStyle()` readers across app mount, placement, persistence, sheet stacking,
and maximize/snap restoration. Collapse preserves the authored expanded height;
projection rollback restores both the child frame and outer host styles plus the
canvas backing size before repaint. Durable `yore.window-geoms` storage remains
numeric and unchanged. Parent verification passes 43 focused tests with 340
assertions; Bun 1.4.2 passes all four gates with 3,299 tests and 31,428
assertions, and all 28 Calculator PNGs are byte-identical with decoded AE 0.
Evidence and the parent replay are in
`/private/tmp/renderer-authored-geometry-final-20260913/EVIDENCE.md` and
`/private/tmp/parent-authored-geometry-final-focused-20260913.log`.

The browser host probe constructs the exact outer `canvas.yore-win-host`
relationship consumed by production geometry code; native compositor support
was unavailable, so it proves only that emulated host relationship and is not a
full live-native-host claim. Skia captures `zIndex: null` and continues to reject
z-index writes. Preexisting snap transaction ordering, stale semantic-handle
mappings, and generic orphan-sheet behavior remain outside this correction and
are classified in
`/private/tmp/renderer-authored-geometry-lifecycle-review-20260913.md`. Step 5
and the overall renderer plan remain in progress. The later bounded font entry
records the accepted live integration and its remaining limits.

The bounded font integration is accepted in the live combined tree. The exact
34 reviewed hunks preserve the accepted authored-geometry work while adding the
pinned CanvasKit 0.42.0 source patch for native 26.6 line advance, explicit
forced-strut handling only where requested, and private provider ownership:
`SkiaText` owns its provider while each paragraph borrows it. CSS normal
line-height behavior remains unchanged. Bun 1.4.2 passes all four gates with
3,304 tests, 31,449 assertions, and zero failures. All five Calculator scenarios
and 28 PNGs are byte-identical to the staged candidate; the intentional explicit
line-height changes the prior 290 height to 290.296875 in every scenario.

The actual service-worker-controlled browser reports ready and resolved UI/mono
faces for VT323 plus Noto Sans Symbols. Parent inspection covers the paired arrow
and `gyp` browser samples and the integrated Skia UI/display fallback raster.
Evidence is indexed under
`/private/tmp/font-live-accepted-20260913/INDEX.md`, with final gate logs at
`/private/tmp/font-live-final-*.log` and inspected images at
`/private/tmp/font-live-final-browser.png` and
`/private/tmp/font-integrated-fallback-20260913.png`. This is not full typography,
native-host, IME, preformatted-text, decoration, or automatic font readiness;
those obligations remain open, and Step 5 is still in progress.
The index SHA-256 is
`71eec1a1fc2c1e1644599e375306cbfbda4e61a63037b41cce1314a354a819ba`.
No exact physical full-workspace predecessor survives: per-path hashes, the
reviewed patch, and accepted geometry evidence establish the predecessor, while
the combined clone is the candidate. The rejected blank capture has no
established cause.

The bounded CardTable DOM redundancy deletion is accepted. Three selectors were
removed after retained CardTable state was shown to author position, size, clip,
cursor, touch behavior, card background, and shadow. Native box sizing, borders,
radii, root-board touch policy, pile backgrounds, card-back paint, and other
native presentation remain and are still open for separate ownership review.
The final `dom-renderer.ts` SHA-256 is
`c441c465ad602360a875882f3df55c4e5ae98f051d036f8834a37c0f5218fb27`;
the exact incremental diff SHA-256 is
`d178ca112172305fffa6c428e1d631f58a1a1033d36781680fea9aefc347e734`.
Evidence is under `/private/tmp/renderer-cardtable-dom-delete-20260913/`.

Actual Hearts and Solitaire fixtures each retain 52 cards. Parent-inspected
paired screenshots have exact whole-Window RGBA crops; the only full-page
change is the clock bounding box at 913,742–919,751. Trusted interactions cover
Hearts reaching a three-card selection, an invalid Solitaire drag returning to
origin, a stock tap changing top z-index from 120 to 117, and a board-gap tap
with byte-identical raw pixels before and after. Bun 1.4.2 passes all four gates
with 3,304 tests and 31,449 assertions; focused validation passes 27 tests with
135 assertions, and all 28 Calculator PNGs are byte-identical to the accepted
font predecessor. This accepts only the DOM deletion. It establishes no Skia
CardTable parity, and Step 5 remains incomplete.
