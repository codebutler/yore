# Renderer recovery status

> **Superseded for current planning (2026-09-19).** This file preserves the
> September recovery evidence and chronology, but several “current” statements
> describe older source and the retired Yoga pin. Use the
> [2026-09-19 renderer reorientation](renderer-reorientation-20260919.md) for the
> current baseline, verified gaps, and next execution order.

Updated 2026-09-08 against `b5f13660ea176af97d057827889a18869ca19f43`
and the preserved uncommitted worktree. The approved execution sequence is
[Correcting renderer ownership before further expansion](renderer-correction-plan.md).
The required outcomes remain those in the
[renderer independence and Yoga/Skia plan](headless-calculator-renderer-plan.md).

## Current verified baseline

Step 0 is accepted as the recovery baseline. The recoverable checkpoint is
`/private/tmp/renderer-recovery-20260907`; generated evidence and the complete
command record are in `/private/tmp/renderer-baseline-20260907/BASELINE.md`.
Current executions established:

- all five real browser-free Calc scenarios pass, producing 28 PNGs with the
  complete frame, display, genuine four-column grid, and all 19 controls;
- the focused calculator/widget/renderer suite passes 160 tests and 2,586
  assertions, while compiler failure-path tests pass 3 tests and 11 assertions;
- `bun run typecheck` passes with the actual compiler and all current no-DOM,
  import-direction, retained-boundary, and calculator-graph gates executing;
- `bun run lint` and `bun run format:check` pass, with formatting checking 2,100
  files;
- CanvasKit 0.42.0 manifest hashes and CPU validation pass (815 painted pixels,
  2,257-byte PNG, no browser globals), and Yoga manifest hashes plus vendored
  grid validation pass across nesting, spans, intrinsic tracks, relayout,
  aliases, and auto-fill behavior;
- the existing retained DOM/browser-canvas acceptance suite passes, and a pinned
  `agent-browser@0.36.0` run drives the real DOM and live software-canvas Calc
  through the same `1 + 2 = 3` state with complete content and no browser errors.

Primary images are `arithmetic/result.png`, `keyboard/result.png`,
`operations/divide-zero.png`, `frame/collapsed-hover.png`, and
`dom-canvas-arithmetic-full.png` beneath the baseline directory.

The current comparison records one documented baseline difference: Chromium's
native VT323 keypad glyphs appear heavier than Skia's rasterization despite
matching loaded font and typography settings. The final matched-active images
resolve the earlier active-state mismatch. The canvas fixture's zero copy
differences prove only that its private backing canvas reached the presentation
canvas unchanged; they do not prove DOM-to-Skia pixel equality. Browser-free CPU
rendering and browser-canvas operation do not establish a native OS host.
The bounded shaped-text foundation is accepted. `SkiaText` now uses one owned
Paragraph authority for measure and paint; typed slant drives conditional
synthetic italic while real italic faces remain intact, whole-input glyph
coverage is validated, only the empty-content width sentinel is normalized,
native-metric unbreakable overflow is admitted, and ellipsis retains its
existing implicit-nowrap behavior. Focused validation passes 11 tests with
1,114 assertions; parent text/paragraph/scroll/Calculator validation passes 30
tests with 1,415 assertions. Evidence is in
`/private/tmp/renderer-step6-shaped-text-foundation-20260908/` and
`/private/tmp/renderer-step6-parent-shaped-nowrap-20260908.log`. Typography
conformance now includes accepted Paragraph ellipsis lowering: intrinsic
measurement remains natural single-line min=max, paint uses native U+2026 at
the supplied width and authored alignment, and caller clipping remains
authoritative. Parent validation passes 40 tests with 2,335 assertions; five
CPU scenarios and 28 PNGs are unchanged. Evidence is in
`/private/tmp/renderer-step6-ellipsis-implementation-20260908/` and
`/private/tmp/renderer-parent-ellipsis-consumer-20260908.log`. A bounded native
audit also confirms the current 400–700 weight lowering for the two registered
core faces; `/private/tmp/renderer-step6-weight-conformance-20260908/` records
the result. Arbitrary host-supplied/variable weights, preformatted whitespace,
emergency breaking, multi-break below-min behavior, and baseline/line-box
parity remain open.

Step 1 is in progress. Accepted slices now include the shared widget kernel and
closed Button operation protocol, the platform-to-GUI runtime and concrete GUI
realization import gates with focused negative regressions, and browser-free
internal contracts for mounted text-editing sessions and explicit semantic group
scope membership. The editing contract specifies UTF-16 selection/composition,
sequenced native observations, revisioned replacement acknowledgments, bounded
echo suppression, undo/composition policy, and disposal/remount rejection. The
group registry proves semantic membership and pre-effect mount rollback across
two roots; native radio normalization and rollback are accepted in the Step 3
evidence below. Full text editing/IME realization remains a later toolkit
requirement. The focused
`editing-session-contract.test.ts` and `semantic-group-scope.test.ts` suites pass
16 tests and 43 assertions.

Step 2 is accepted at this checkpoint. The implementation moves Button pointer,
keyboard, and programmatic transitions into the shared GUI coordinator with correlated
operations, closed native-default and propagation results, shared pressed-state
projection, stale-route suppression, and focus-request lifecycle checks. The DOM
adapter retains native Button execution and observation; the Skia adapter now
supplies geometry, pointer/key facts, physical focus results, realization
availability, and paint projection without a separate Button state machine.
Renderer input configuration and host sinks are required rather than optional.

The host integration also establishes explicit global, semantic, and
transient keyboard tiers; keeps single-window activation and shortcut-lead
selection together; and routes the live canvas through the shared broker. Canvas
focus is published only after physical focus succeeds. Native pointer response,
stop-only propagation, host blur, mount-time focus, local-key context, physical
canvas attachment, and CSS presentation visibility are translated as host facts.
The temporary Slider local-key bridge remains until Step 4.

Fresh browser-free evidence is under
`/private/tmp/renderer-recovery-20260907/step2-cpu`: all five real Calc scenarios
(`initial`, `arithmetic`, `keyboard`, `frame`, and `operations`) pass, their files
are covered by `SHA256SUMS.txt`, arithmetic ends at `3`, keyboard ends at `56`,
and the complete operations and frame lifecycle journeys pass. The pointer path
asserts non-visible focus projection, and the inspected arithmetic PNG has the
complete 19-key grid without a pointer focus ring. Focused Calc, Skia Button,
Slider, and pointer suites pass locally. The refreshed aggregate passes 2,996
tests and 26,427 assertions with zero failures; lint, formatting, and typecheck
also pass. The final retained browser run exercises native-delegated DOM and live
canvas Button/default-action, focus, keyboard-tier, propagation, disconnected and
hidden host, and stale-lifetime journeys. Matched-active DOM/canvas artifacts are
under `/private/tmp/renderer-step2-acceptance-20260907`; both show the complete
19-key calculator at display `3`, with matching grid arrangement and a two-column
zero key.
The exact browser command was
`YORE_E2E_URL=http://127.0.0.1:8011 bun scripts/e2e/retained-dom-renderer.mjs`;
it exited zero, and the command record and scope are in that directory's
`ACCEPTANCE.md`.

Step 3 is accepted. It includes the pure bounded checkbox/radio
behavior reducer, the semantic group membership and prepared transaction
controller, and Skia's mechanical checked/group/ARIA projection, rollback,
pressed-state, snapshot-isolation, and partial-mount cleanup hooks. Focused
tests cover cross-root explicit scopes, empty-group singleton radios, genuine
index-zero incoming checked insertion and reparenting, checked subtree winners,
checkbox/radio group separation, stale projection revisions, partial projection
failure, throwing-handler recovery, delayed publication, and retirement of only
the incoherent root after immediate or queued structural admission failure.
Shared raster pointer, Space, radio-arrow, Tab, focus/default, overlap, and stale
lifecycle routes now pass their focused integration tests. The current owned
behavior, Skia integration, and Calculator set passes 59 tests with 204
assertions. All five CPU Calculator scenarios were refreshed under
`/private/tmp/renderer-recovery-20260907/step3-cpu`; arithmetic and collapsed
hover retain the exact accepted Step 2 hashes recorded there. The final native
DOM run on the frozen post-`rollbackComplete` source passed its provisional,
settlement, rollback-failure, identity, lifecycle, and genuine incoming-insert
coverage; evidence is under
`/private/tmp/renderer-step3-acceptance-20260907`. All four gates pass, including
the full 3,085-test, 26,712-assertion aggregate recorded under
`/private/tmp/renderer-step3-final-20260907`.
Step 2 and the first Calculator milestone remain fully accepted; this ongoing
work does not revise that checkpoint.

Step 4 is accepted at this checkpoint. Its Progress slice has one GUI-owned
determinate/indeterminate/max model. The Skia painter consumes the accepted
snapshot directly and bounds only realized draw geometry; it neither imports
GUI policy nor feeds back an alternate value or accessibility state. Focused
GUI/Skia tests cover normalized determinate values, repainting, coherent
`valueNow/valueMin/valueMax`, and removal of `valueNow` for indeterminate state
(3 tests, 25 assertions), and the current typecheck passes. This accepts model
and accessibility ownership, not Progress visual parity: native DOM currently
paints an indeterminate striped row while Skia leaves the indeterminate track
empty. Matching indeterminate paint/animation remains later widget-rendering
work. Twenty-two automated native range scenarios record key, drag, authored
write, detach/reinsert, cancellation, and overlap reference behavior in
`/private/tmp/renderer-step4-native-range-automated.json`. The live Slider
cutover establishes GUI-owned numeric normalization, value/commit
behavior, mounted input coordination, logical focus and local-key context,
per-control prepared projection, and correlated capture cleanup are wired
through the required renderer contract. DOM and Skia report native or
mechanical facts through that seam; their legacy Slider value, key, capture,
and generic-event fallback policy has been removed. Focused shared and adapter
suites cover projection rollback and retry, stale remounts, pointer/key overlap,
callback failure recovery, native drag, and bounded operation ledgers. Bounded Button/canvas pointer exception cleanup now retires shared and
adapter state, releases physical capture in `finally`, ignores the resulting
lost-capture echo, and permits a fresh interaction; the dedicated live-canvas
proof is `/private/tmp/renderer-step4-canvas-pointer-cleanup.log`. These repairs
do not revise the accepted Step 2 or Step 3 checkpoint claims.

All five browser-free Calculator scenarios pass under
`/private/tmp/renderer-recovery-20260907/step4-cpu`; its 39-file manifest
verifies, and the inspected arithmetic and collapsed-hover images retain the
exact accepted Step 3 hashes, all 19 controls, the five-row grid, and the wide
zero key. The final four gates are recorded under
`/private/tmp/renderer-step4-final-gates-20260907`: lint, formatting, and
typecheck pass, and `bun test` reports 3,137 tests, zero failures, and 26,946
assertions. Before/after hashes cover the same 8,074 source files with no source
or dirty-status change during those gates.

The focused `slider-projection` and `slider-migrated` browser suites and the
full retained aggregate pass on the final source; commands and scope are in
`/private/tmp/renderer-step4-dom-acceptance.md`, with logs at
`/private/tmp/renderer-step4-slider-migrated.log` and
`/private/tmp/renderer-step4-retained-aggregate.log`. The normalized final DOM
Calculator image
`/private/tmp/renderer-step4-dom-calc-active-3-focused3.png` is RGB-identical to
the Step 3 DOM reference. The current complete canvas Calculator image
`/private/tmp/renderer-step4-live-canvas-calc-active-3.png` differs in 1,608
pixels, confined to the native physical-focus outline and its corner
antialiasing. This is measured host-state evidence rather than a blanket
DOM-to-Skia parity claim. The disabled Slider thumb styling, Progress
indeterminate paint/animation, and native-versus-Skia typography remain Step 5
conformance work and are not accepted as permanent visual differences.

Step 5 is in progress on the preserved dirty tree. Window policy now owns one
complete, frozen accepted value with exactly ten booleans: `visible`,
`minimized`, `active`, `closed`, `collapsed`, `maximized`, `attention`,
`offDesktop`, `taskButtonHidden`, and `pinned`. Program code reads and revises
that value through the semantic Window identity; a missing identity fails
closed. Prepared renderer projection receives the complete value plus explicit
issued and expected-accepted revisions. Commit and rollback are callback-free,
and publication happens only after both semantic and renderer commits. The
state controller returns the exact accepted transition and a `current()` guard;
callers do not predict the next revision. `Window.applyFrameState` also offers
an optional public postcommit receipt callback. It runs after both commits,
arbitrary callback failures are retained, required publication and input
suspension continue, and reentrant supersession is rechecked before every tail.

The retired renderer commands no longer read or write window state, and Skia no
longer infers minimized from invisibility or closed from renderer disposal. Skia
keeps collapse layout as a private two-pass presentation over the latest
authored geometry and direct attached body identity. Program predicates in the
registry, taskbar/window policy, dialogs, virtual desktops, shortcuts, and the
Wayland host now use accepted semantic state. Shared input routing independently
rejects an unadmitted, hidden, minimized, closed, or off-desktop Window. A
collapsed Window remains eligible for its titlebar and Window shortcuts while
its suspended body controls remain ineligible. Activation policy selects the
semantic input lead rather than a renderer-private native marker.

Cold launch uses a generic deferred reveal intent bound to the exact mounted
Window lifetime. Accepted explicit availability writes cancel the intent even
if they write the same value; active, maximized, attention, pinned, and other
refinements do not. Failed/rolled-back projections preserve it, and reentrant
callbacks cannot consume or restore a newer intent. The font-ready program
drain takes a finite map snapshot, consumes only exact entry-live identities,
attempts every starting reveal despite callback failures, preserves a single
arbitrary thrown value, aggregates multiple failures, and leaves callback-added
work for the next drain. This replaces the obsolete exact-revision font token,
which incorrectly treated unrelated frame refinements as cancellation.

Sheet and modal dismissal first commits semantic hidden/inactive state and uses
the exact postcommit receipt to decide whether mechanical teardown still belongs
to that transition. It clears semantic input lead, rechecks reentrant reopen or
replacement, preserves a newly installed teardown slot, completes native
cleanup after a postcommit callback failure, and retains cleanup failures.
Window unavailability suspends mounted Check, Slider, focus, pending focus, and
legacy adapter-owned input without discarding authored values or controllers.

Native `WindowHandle.setFlags` remains temporarily limited to five unaccepted
fields. `userClosed`, `dirty`, `snapped`, and `detached` are deferred semantic
policy debt. `animating` is correlated presentation-status debt. This narrowing
does not accept those markers as final ownership. Read-only minimized/closed
inspection inside DOM window-effect realization remains a classified platform
exception for animation eligibility; it does not authorize program policy to
read native markers.

The earlier moving-tree diagnostic under
`/private/tmp/renderer-step5-diagnostic/` (3,158 pass, three failures) is
historical and superseded: it exposed one retired Calculator command and two
fixtures that interacted with intentionally unrevealed Windows. After those
fixtures were admitted through semantic Window policy, the refreshed diagnostic
under `/private/tmp/renderer-step5-diagnostic-2/` reports 3,168 tests, zero
failures, and 27,061 assertions across 466 files.

The frozen retained browser aggregate exits zero, and trusted DOM plus
live-canvas Calculator journeys end at display `3` with complete frame/control
geometry.
Browser sheet and modal probes confirm accepted semantic hide, inert/focus
cleanup, delayed physical removal, and throwing focus-loss continuation. The
record and artifact hashes are in
`/private/tmp/renderer-step5-dom-acceptance/ACCEPTANCE.md`. The local browser
font cache prevented a fresh network-latency cold-font reproduction, so that
path rests on inspected program wiring plus shared deferred-intent and real
RecordingRenderer drain regressions. The normalized DOM image is byte-identical
to the immutable Step 4 reference at SHA-256
`1b4b55ab75493177e8057ce91e8a00ad2d895565ad4dec9ea373010129f38a9f`;
the normalized live-canvas image is byte-identical at
`4c5931544522e63b75cdbf26da643f598486afcf344d68fd44fc7d62f588666e`.
Both contain the full frame, display `3`, all 19 controls, five-row grid, and
wide zero key. The frozen CPU manifest contains 39 artifacts; all 28 PNGs are
byte-identical to Step 4.

The bounded Window state slice is accepted. Frozen gates under
`/private/tmp/renderer-step5-window-final-gates-20260908/` report lint,
formatting, typecheck, and aggregate exit zero; the aggregate has 3,181 tests,
zero failures, 27,102 assertions, and 467 files. Before/after hashes cover the
same 8,085 tracked plus nonignored-untracked files, and source, dirty-status,
index, cached-index, and HEAD diffs are empty. The canonical clean aggregate log
is `bun-test.log`. An earlier runner-capture overlap produced two passing runs
in `bun-test-interleaved-diagnostic.log`; it is retained only as diagnostic
provenance and contributes no elapsed-time or acceptance claim. These
documentation-only acceptance changes were made after the frozen gates.

The bounded canvas pointer-leave slice is also accepted. The DOM canvas host
reports the actual leaving pointer identity through the presentation-only
`pointerLeave(tree, pointerId)` seam. `SkiaWidgetRenderer` clears hover only when that pointer
still owns it and the exact tree lifetime is live; it synthesizes no routed
move, cancel, up, default action, focus change, capture release, activation, or
value commit. Hover ownership is installed before public callbacks, delivery
re-reads capture after outside-press callbacks, and a reentrant newer pointer
cannot be overwritten by an older tail. Focused validation passes 61 tests and
312 assertions. Trusted browser Button and Slider journeys preserve operation
and capture until the real up, and actual leave restores the exact Step 4
Calculator image without changing display `3` or focus. Evidence is in
`/private/tmp/renderer-step5-pointerleave-20260908/EVIDENCE.md`.

The bounded Slider hover/cursor slice is accepted. `SLIDER_DEFAULTS` owns
separate root `pointer`, disabled-root `not-allowed`, thumb `pointer`, and
active-thumb `grabbing` recipes. Authored root cursor retains final precedence
for the root/track result; active grabbing is a thumb recipe rather than a
whole-control state. Skia presentation re-hits stored real-pointer geometry,
including disabled controls, while shared input eligibility remains strict, so
presentation updates do not start a disabled Slider operation.

The canvas host uses total CSS serialization for the closed cursor value: image
URLs are quoted and escaped, finite hotspots remain native input, and
invalid/nonfinite hotspots realize the mandatory raw declared fallback. There
is no late rejection, rejected-value cache, or postcommit host throw. Geometric
null and disposal restore the exact previous inline cursor and priority. Native
thumb declarations and runtime input/canvas cursor results were inspected; OS
cursor pixels over a native range thumb are unavailable to the browser harness.

Paired 129x18 DOM/Skia disabled-hover output is RGB-identical. Earlier aligned
evidence measures enabled neutral, disabled neutral, and authored opacity within
one RGB level and enabled hover exactly. Five CPU scenarios retain the same
geometry and results: 25 of 28 PNGs are byte-identical to Step 4, while the
remaining 29-, 29-, and 5-pixel restored-frame glyph deltas match native
stationary-pointer re-hit evidence. Parent validation passes 72 focused tests
with 398 assertions and 203 renderer tests with 2,721 assertions; DOM typecheck,
lint, format, native cursor, and pointer-leave suites pass. Evidence is in
`/private/tmp/renderer-step5-slider-cursor-20260908/EVIDENCE.md`. Earlier
rejected-cursor-cache claims are superseded.

The bounded Progress indeterminate slice is accepted. The neutral recipe owns
one coherent 14 px, -45 degree hatch and phase for the transparent host and
0.08 inner-track layers. DOM animates the host-owned inherited phase across
nested shadow roots and injects each tree's reduced-motion preference. Skia
uses a color-independent alpha-mask tile at the live raster scale and a
renderer-private start ledger; no GUI timer or generic scene epoch was added.
Capability admission samples reduced motion and a finite host clock before a
Progress mount or insertion, including determinate Progress, while unrelated
trees remain clock-free.

Determinate transitions, actual detach/reinsert, semantic layout hide/show,
whole-tree hide/show, and reduced-to-animation transitions restart phase zero.
Visibility-hidden and collapsed-body presentation preserve elapsed phase but
make no frame demand. Reduced paint remains at phase zero without reading the
clock again. Code review confirms cleanup branches for partial raster-resource
acquisition, scale replacement, and renderer disposal; allocation-failure
injection remains part of the broader resource audit.

Ten paired normal/chunky comparisons at DPR 1 and 2 have maximum channel delta
1 or 2. The full colored-parent 160x8 crop differs by 633 pixels at maximum
channel delta 1, confirming the transparent host underlay. Final renderer
validation reports 211 tests, 2,783 assertions, and 43 files; the exact two-file
Progress confirmation reports 6 tests and 37 assertions. Complete typecheck,
exact-source format/lint, and DOM motion checks pass. The browser harness proves
injected live preference changes and forced initial reduced motion; it cannot
dispatch a live change from its existing `MediaQueryList`. All five CPU
scenarios pass and all 28 PNGs are byte-identical to the accepted Slider cursor
checkpoint. Evidence and exact provenance are in
`/private/tmp/renderer-step5-progress-20260908/EVIDENCE.md`.

The Tool, tint, and ghost Button recipe migration has verified geometry, state,
and default projection, but the family remains open for raster and focus
conformance. Shared defaults now own each family's
layout, paint, disabled appearance, and state precedence. Tool keeps mono
typography, a distinct semantic pressed state, and its direct-icon disabled
background shorthand; authored selected state remains separate and later in
precedence. Tint and Ghost inherit typography family. Ghost explicitly owns the
production Window-body padding and disabled opacity, so those two values no
longer depend on ambient base CSS, while retaining transparent paint and its
pointer cursor. DOM and Skia consume these shared records
through their existing realization paths. No shared focus recipe was
added: Tool, tint, and ghost focus remains unresolved UA/native presentation
work required before this family can be accepted.

Final source verification reports 218 renderer tests, zero failures, 2,830
assertions, and 44 files in
`/private/tmp/renderer-step5-button-recipes-verification-20260908/renderer-final.log`.
All five Calculator CPU scenarios pass under
`/private/tmp/renderer-step5-button-recipes-cpu-20260908`; all 28 PNGs are
byte-identical to the accepted Progress checkpoint and the evidence manifest is
present. The parent full typecheck, exact five-file format and lint checks, and
git diff check pass in the corresponding `*-final.log` files.
All 17 native/Skia state pairs verify matching face geometry and default/state
projection: outside recorded glyph bounds, channel deltas are at most 1. The
active-window label-crop comparison remains bounded evidence:
`paired-labels.json` records Tool 210 text-only differing pixels at maximum
channel delta 106, Tint 515 pixels including a maximum-delta-1 blue border and
text up to 175, and Ghost 258 text-only pixels at maximum delta 96. It does not
establish full text or icon raster parity, and focus remains required. The
inactive-Window comparison led to a bounded shared correction.
`FRAME_INACTIVE_OPACITY` supplies the settled `.92` whole-frame default to the
DOM frame stylesheet and SceneLayout before authored root paint. Accepted
Window `active` state remains authoritative, and authored opacity still wins or
can be cleared back to the inactive default. Same-lifetime native
active/inactive/reactivated evidence measures `1/.92/1`; authored `.63` remains
`.63`. The 13-frame CPU comparison changes only the expected inactive
Calculator image. Evidence is in
`/private/tmp/renderer-step5-inactive-frame-20260908/EVIDENCE.md`.

A bounded generic user-interaction eligibility seam now prevents disabled
retained geometry from activating an enabled generic press owner or acquiring
physical DOM focus. Hosts submit the captured logical retained target path;
the GUI validates exact current ancestry and control, semantic, Window, layout,
and realization eligibility. Generic press dispatch revalidates during capture
and bubbling. Skia retains down and up physical paths and retires an arm when
an accepted intermediate patch invalidates either. Specialized Button, Check,
and Slider settlement paths remain unchanged. Trusted native evidence confirms
disabled Tab rejection with focus retained on the prior enabled Tab, keyboard
skip, one enabled activation commit, and matching physical/accepted focus for
an enabled portaled Tab. Raw records are under
`/private/tmp/renderer-step6-tabs-segmented-native-20260908/after/`.

The combined frozen verification passes 688 GUI/renderer tests with 7,798
assertions across 118 files, full typecheck, exact changed-file lint and format,
and diff check. Logs are in
`/private/tmp/renderer-step6-combined-verification-20260908`; exact commands and
provenance are in that directory's `EVIDENCE.md`. Specialized
compound-child physical-path parity and coalesced same-batch lifecycle
transitions are not established by this bounded generic correction.
The retained browser aggregate also passes; `EVIDENCE.md` records its command
and `browser.log` preserves the raw output.

The bounded corner prerequisite widens `PaintState.radius` to closed per-corner
values, with shared rounded-box geometry supplying paint, clip, and hit-test
consumers. The corrected clip fixture verifies actual clipping and hit testing;
separate SceneLayout/default tests verify segmented sibling topology and
authored-radius precedence. This is generic geometry authority; it does not by
itself accept Tabs/Segmented visual parity, and cross-host edge antialiasing
remains subject to the recorded pixel tolerances.

The current Tool/Tint/Ghost typography assessment finds no actionable Tint
baseline defect. Tool and Ghost VT323 labels plus the `play` icon have matching
support bounds. Tint has a one-row support difference consistent with the
measured 0.4 px baseline variance and within the approved 1 logical pixel
tolerance. Full UA focus behavior, broader fonts and scripts,
shaping/style/fallback fidelity, and representative icon coverage remain open.
Evidence is in
`/private/tmp/renderer-step6-typography-icon-assessment-20260908/ASSESSMENT.md`.

The bounded Window geometry contract now uses numeric target-coordinate pixels,
shaped percentages, and reset values. It preserves omission versus explicit
reset, clones authored percentage values, validates the complete patch before
host mutation, and keeps negative positions while rejecting negative sizes,
invalid stacking values, and nonfinite resolved lengths. Root percentages track
changing renderer containing metrics; nested percentages remain relative to
their retained parent, and auto roots remain intrinsic. Trusted native evidence
confirms the DOM positioned padding-box basis, live target resize, omission,
`undefined`/`null` reset, collapsed-height restoration, atomic invalid batches,
and preservation of an already-running move after rejection. Focused validation
passes 39 tests and 282 assertions; the parent independent geometry/Yoga run
passes 46 tests and 328 assertions. Evidence and exact source timing are in
`/private/tmp/renderer-step5-window-geometry-20260908/EVIDENCE.md`. Initial
numeric options are also accepted after semantic and defensive renderer
preflight: invalid snapshots fail before native realization, Skia resources,
registration, or an earlier patch in the same insertion batch. Negative
positions, intrinsic omission, and Skia target-position precedence remain
supported. Final focused validation passes 32 tests and 247 assertions, with
trusted native insertion evidence in
`/private/tmp/renderer-step5-window-initial-geometry-20260908/EVIDENCE.md`.
The bounded `set-body-size` viewport contract is now accepted. A private host
owns frame sizing, clipping, and public body measurement while the authored
inner retains layout, paint, transforms, children, and one semantic identity.
Content-box roots, 1x1 sizing, later resize, collapse, replacement, disposal,
and rollback are covered in
`/private/tmp/renderer-window-viewport-final-20260908/`; parent validation passes
3,262 tests with 30,482 assertions, all four gates and the browser aggregate,
and all 28 Calculator PNGs are unchanged. The bounded DOM inner-scroll
correction is accepted: authored inner content owns commands and observations,
same-frame replacement and disposal reject stale routes, ordinary/nested
ScrollViews remain unchanged, and Skia retains authored scroll metrics beneath
the fixed public body viewport. Parent validation passes 3,266 tests with
30,787 assertions, all four gates, and the browser aggregate; evidence is in
`/private/tmp/renderer-window-body-scroll-final-20260908/` and
`/private/tmp/renderer-step6-parent-scroll-shaping-final-20260908/EVIDENCE.md`.
The bounded Wayland body-size correction is accepted. Its boolean private host
operation resolves the exact mounted semantic Window, while compositor dedup
retains accepted window identity and size and guards lifecycle, replacement,
maximize, both resize paths, synchronous nested requests, and failures. The old
native handle sizing hook and frame retry are deleted. Two exact mounted DOM
body sizes are verified immediately and after layout; this does not prove a
guest buffer, guest interaction, or wider Wayland conformance. Parent validation
passes 3,288 tests with 31,344 assertions across 477 files and all gates.
Evidence is in
`/private/tmp/renderer-wayland-body-size-candidate-20260913/EVIDENCE.md`.
The remaining private WindowHandle bridge is unchanged migration debt.
Active paper-frame presentation and private persisted frame strings remain open.

The preceding bounded paper contract narrowing is accepted. Stickies now sends
the closed `paper?: boolean` intent through semantic construction and the
renderer contract, the DOM marker stays private, and unused native skin string
accessors are gone. Parent validation passes 3,289 tests with 31,353 assertions
across 477 files plus lint, typecheck, format, and the full suite. Evidence is
in `/private/tmp/renderer-paper-contract-candidate-20260913/EVIDENCE.md`. Its
light captures are not exact, original browser probe output was not retained,
and one predecessor test copy was reconstructed; active paper presentation is
still open.

Paper visibility and structure are now accepted as a bounded slice. One shared
accepted-state derivation controls hidden title layout/eligibility and muted
resize hit presentation across DOM and Skia; paper collapse is omitted, body
focus is preserved, title focus is reconciled, rollback restores projection
markers, and paper color no longer stamps structural skin. The combined tree
passes 3,293 tests with 31,377 assertions and all gates. The final focused run
adds three assertions and passes 45 tests with 206 assertions; it is not a
later full-suite assertion total. Evidence is in
`/private/tmp/renderer-paper-presentation-candidate-20260913/`. Paper paint,
theme, scrollbar, and pointer-capture parity remain open; the evidence records
the reconstructed Window.ts predecessor, different-note contact images, and
missing generic predecessor measurement across the full old code.

The accepted `noCollapse` frame option removes Run's hidden semantic collapse
control at the shared template and deletes its CSS resource plus both delivery
routes. Focused validation passes 25 tests with 88 assertions; inspected Run
before/after crops preserve the frame and content with only a caret delta.
Evidence is in `/private/tmp/renderer-run-no-collapse-final-20260908/`, with
parent acceptance in `/private/tmp/renderer-parent-no-collapse-20260908.log`.
The dead boot-panel shadow adoption and unused dialog `styles` option are also
removed after a zero-caller audit; global boot curtain styling remains.

The bounded DOM-owned shadow-base correction is accepted. WindowBody and
Surface roots synchronously receive the universal layered base and shared live
rule sheet from the DOM renderer; `appStyles`, `layeredBase`, the WindowFrame
resource registry, and the Surface style-provider seam are removed. Parent
validation passes 3,270 tests with 31,285 assertions, all four gates, and the
retained browser aggregate. Standalone bootstrap, live rule growth,
replacement, failure cleanup/retry, and an exact-source same-tree cascade
counterfactual for Folder Sync, mounted Wayland chrome/canvas, and a Droplet
console are recorded under
`/private/tmp/renderer-dom-owned-base-candidate-v2-20260908/`,
`/private/tmp/renderer-dom-owned-base-cascade-ab-20260908/`, and
`/private/tmp/renderer-parent-base-ellipsis-final-20260908/EVIDENCE.md`.
The counterfactual is not a full-revision visual comparison and does not cover
a Wayland guest buffer or interaction. The follow-up document live-sheet
deletion is accepted as a bounded slice. Mount-local retained `[hidden]`
handling covers valid recipe-less flex snapshots, the `gui-app.ts` and taskbar
document adopters are removed after a zero-production-caller audit, and the
accepted five-sheet shadow tuple is preserved. Fresh focused browser evidence,
the retained browser aggregate, exact six-file sources and hashes, and the
coordinated 3,275-test/all-gate result are in
`/private/tmp/renderer-document-live-deletion-accepted-20260913/EVIDENCE.md`.
The original September 8 temporary files were cleaned before final review; the
current hashes match the previously recorded candidate values exactly, though
the originals can no longer be independently rehashed. This does not accept the
overall renderer migration. Active paper presentation remains open.

The adjacent bounded Yoga correction preserves logical geometry without native
pixel rounding by giving each layout node a point-scale-zero configuration and
disposing that configuration with the node, including constructor failure.
Skia surface composition now rejects stopped trees before touching released
surface or presentation resources. The measured native title baseline differs
by 0.2 logical pixels and is within the current geometry tolerance. Glyph
coverage, weight, shaping and fallback, broader typography, and UA focus remain
open; this does not establish complete title or Calculator glyph parity.
StatusBar and data-table header neutral defaults now reach DOM and SceneLayout,
but native all-state and Skia paired evidence is still pending. The combined
bounded source validation passes 703 tests and 8,005 assertions across 119
files, full typecheck, exact 17-file lint and format checks, and diff check. The
retained browser aggregate also exits 0. Its evidence record preserves the
earlier one-test diagnostic failure separately at
`/private/tmp/renderer-step6-combined-geometry-recipes-20260908/EVIDENCE.md`.

The bounded Grid auto-fill admission slice is also accepted. Own-present
`autoColumnsMin` and `autoFillColumnWidth` values must be finite and greater than
zero before shared state or patch-queue mutation; explicit `undefined` clears a
mode and omission retains accepted state. DOM and Skia defensively reject direct
malformed inherited patch values and recursively malformed inserted snapshots
before batch mutation. Focused validation passes 87 tests and 635 assertions.
The real DOM probe records unchanged inline serialized width, columns, gap, and
attachment count across rejected batches, followed by valid recovery. Exact
commands, raw logs, probe source/result, and frozen hashes are in
`/private/tmp/renderer-step6-grid-autofill-admission-20260908/`; parent acceptance
is `/private/tmp/renderer-step6-parent-autofill-20260908.log`.

Native Yoga calculated Grid tracks are accepted at pinned Yoga
`983008479dc44b64503071c9ee8d76c6704ff309`. The grid-only linear representation
preserves percentage coefficients plus point offsets, resolves intrinsic
percentage tracks in Yoga's second sizing pass, clamps negative used track
sizes, supports direct row/column/auto-track C/Wasm setters, rejects calculated
values on legacy one-float/minmax paths, and maps standalone `fill` to native
100%. Provenance covers 853 native tests. Subgrid and general repeat/auto-fit
syntax remain open. Window body sizing is accepted separately above.
The bounded native subgrid-row and ordinary-padding integration is accepted:
10 focused tests with 69 assertions, generated-artifact verification, 894 native
tests, 28 byte-identical Calculator PNGs, and a parent 3,289-test/all-gate run
are recorded in `/private/tmp/parent-yoga-focused-20260913.log`,
`/private/tmp/parent-yoga-generated-20260913.log`,
`/private/tmp/renderer-parent-yoga-native-20260913.log`, and
`/private/tmp/parent-paper-yoga-full-20260913.log`. The exploratory upstream
refresh is not accepted; the existing pin remains authoritative. The empty-grid
fast path still returns 40x40 instead of 60x60 for a no-child grid with one fixed
20px track per axis and 20px padding. That defect and general repeat/auto-fit
remain open; this is not full Grid acceptance.

The bounded Yoga flex private-adapter correction is accepted. Only internal
config bit 16 is cleared and every other bit is preserved; the exact public
grow fixture corrects 60/30/30 to 180px for each child. Parent verification
passes 11 focused tests with 71 assertions, 3,294 full tests with 31,382
assertions, all four gates, and 28 byte-identical Calculator PNGs. This flex
erratum is closed without changing the remaining Grid gaps.

Step 5 overall remains in progress: recipe/default reconciliation, bounded grid and
typography conformance, resource admission/cleanup, and the Window geometry/
application-style seams remain. Original milestones 2 through 5 are still
required; no Step 5 recovery deferral removes work from the full toolkit,
desktop, capability, or live-native-host plan.

## Completion matrix

| Requirement | Status | Evidence required to advance |
| --- | --- | --- |
| Recovery Step 0: preserve and baseline current work | Accepted | Recoverable checkpoint, current command record, inspected CPU/DOM/canvas artifacts, and explicit deviations are recorded above. |
| Recovery Step 1: specify and enforce the interaction boundary | In progress | Accepted kernel, Button protocol, import gates, and internal editing/group lifecycle contracts are present with focused tests. Adapter integration and final interaction-order acceptance remain. |
| Recovery Step 2: Button and real calculator proof | Accepted | Shared Button ownership, native-delegated DOM and raster routes, live canvas lifecycle, five CPU scenarios, matched-active calculator artifacts, all four gates, and the full aggregate suite pass at this checkpoint. |
| Recovery Step 3: checkbox and radio migration | Accepted | Shared checkbox/radio behavior, explicit-scope membership and failure recovery, authoritative prepared projection, native DOM settlement/rollback, raster input, incoming checked insertion/reparenting, lifecycle cancellation, all four gates, and CPU/browser evidence pass at this checkpoint. |
| Recovery Step 4: slider and focus/capture lifecycle | Accepted | GUI-owned Slider value/commit and focus policy, native evidence, DOM and Skia projection, geometry and physical-effect results, failure, blur, capture-loss, disposal, stale-remount, five CPU scenarios, browser acceptance, all four gates, and the full aggregate pass at this checkpoint. Progress model/ARIA ownership was accepted here; indeterminate presentation is accepted in the bounded Step 5 slice above. |
| Recovery Step 5: styles, layout, window state, resources | In progress | The bounded Window state, canvas pointer-leave, Slider hover/cursor, and Progress indeterminate slices are accepted with frozen/focused gates, CPU images, normalized DOM/canvas parity, and retained browser evidence. Remaining recipe/default, grid, typography, resource and application-style work plus later geometry integration debt are tracked in [the Step 5 remaining audit](renderer-step5-remaining-audit.md); calculator visual coverage must remain green. |
| Original milestone 1: browser-free calculator | Accepted | The real calculator renders and accepts input without browser globals through the corrected shared Button boundary, with all five CPU scenarios and inspected PNG evidence passing. Later check/radio/slider/style recovery remains in Steps 3–5. |
| Original milestone 2: reusable toolkit backend | Pending | Complete widget/default inventory, native editing and custom IME contracts, select/progress/scroll/overlay/focus/accessibility behavior, required grid coverage, and CPU/browser lifecycle evidence. |
| Original milestone 3: renderer-independent desktop | Pending | Injected semantic desktop/window services and normal DOM/canvas lifecycle coverage for activation, ordering, modality, menus, dialogs, popovers, viewport, persistence, and keyboard routing. |
| Original milestone 4: capability boundaries | Pending | Typed availability and operations for editor, PDF, media, embedded web/engine, and other vendor/native surfaces, including explicit unsupported-host behavior. |
| Original milestone 5: live native host | Pending | A selected native presentation/input adapter running the same calculator and supported UI in a real OS window with resize, input, close, and cleanup. |

This matrix is the current completion record. Historical entries in
`renderer-implementation-progress.md` remain useful evidence, but do not change a
row's status without the acceptance evidence named here. Runtime native peers and
vendor handles stay adapter-private; only closed value contracts and lifetime-
scoped correlation IDs cross the boundary. Platform code may use erased
type-only references to GUI-owned contracts, never GUI runtime behavior.

The bounded typed retained paper-appearance correction is accepted. It owns a
validated concrete palette at admission, replaces the old color/palette/read
commands with one coherent semantic value, realizes isolated DOM variables,
and supplies only the retained accent to each Skia tree without mutating the
host palette. Its focused suite passes 48 tests with 983 assertions. Matched
light/dark ruled-note browser fixtures and exact outputs are preserved under
`/private/tmp/renderer-paper-appearance-candidate-20260913/`, with the isolated
old-source reconstruction under
`/private/tmp/renderer-paper-appearance-before-browser-20260913/`. This does
not implement Skia paper body recipes or accept full paper paint, chrome,
scrollbar, or pointer-capture parity. Inspected before/after crops retain exact
geometry and computed palette values but contain small unexplained pixel
residuals, so no pixel-identity claim is made.

The bounded composing-key guard is accepted. Composing Enter and Escape now
remain with the native input method for shared `Input` and `TextArea`; ordinary
keys retain the existing callback/default behavior. The focused parent replay
passes 4 tests with 19 assertions. Source hashes, exact synthetic browser
routing results, and the real-IME limitation are recorded in
`/private/tmp/renderer-text-compose-guard-evidence-20260913.md` and
`/private/tmp/parent-text-compose-guard-20260913.log`.

The native text replacement probe remains design evidence only. Current DOM
assignment and `setRangeText` provide no demonstrated undo preservation or
composition-cancel acknowledgment; deprecated `execCommand` behavior is not a
portable executor contract. Dormant cancel/undo policy names therefore do not
mean those policies are supported. Future admission must reject unsupported
composition cancel and undo preserve explicitly, and any deferred replacement
must be tied to the current editing session and a real composition-end
observation. See
`/private/tmp/renderer-native-text-replacement-probe-20260913.md`. No editing
session integration was made. The font work staged at this checkpoint is
accepted live in the later bounded entry below.

The bounded authored Window geometry correction is accepted. Typed
pixel/percentage/null capture replaces seven `frameStyle()` call sites while
preserving explicit zero and host-default reset semantics. App sizing,
placement, sheet z-order input, persistence, and maximize/snap restoration now
read the semantic capture. Collapse and failed projection restore the exact
outer host and child styles, canvas backing, accepted state, and repaint path.
Durable persisted geometry remains numeric. Parent replay passes 43 tests with
340 assertions; the Bun 1.4.2 checkpoint passes all four gates with 3,299 tests
and 31,428 assertions, and the five-scenario 28-PNG Calculator corpus is
byte-identical with decoded AE 0. See
`/private/tmp/renderer-authored-geometry-final-20260913/EVIDENCE.md` and
`/private/tmp/parent-authored-geometry-final-focused-20260913.log`.

The DOM evidence emulates the exact production outer-host relationship because
native compositor support was unavailable; it does not establish a full native
host. Skia reports `zIndex: null` and rejects z-index writes. Numeric storage is
unchanged. Preexisting snap transaction, stale semantic mapping, and generic
sheet-orphan debts remain separate. The later bounded font entry records the completed 3,304-test live-tree
acceptance. This bounded
acceptance does not complete Step 5 or the wider recovery plan.

The bounded font integration is accepted live. Parent review covers the exact
34-hunk integration and confirms it preserves the accepted authored-geometry
slice. The pinned CanvasKit 0.42.0 source patch supplies native 26.6 line
advance; CSS normal line-height is unchanged, forced struts remain explicit,
and provider lifetime stays private with `SkiaText` owning the provider and
paragraphs borrowing it. Bun 1.4.2 passes lint, format, typecheck, and 3,304 tests
with 31,449 assertions and no failures. All five Calculator scenarios and 28
PNGs are byte-identical to the staged result; the deliberate explicit
line-height changes the previous 290 height to 290.296875.

The service-worker browser resolves UI and mono stacks with VT323 plus Noto Sans
Symbols. Parent viewed the paired arrow/`gyp` sample and the integrated Skia
UI/display fallback raster. The accepted evidence index is
`/private/tmp/font-live-accepted-20260913/INDEX.md`; final logs are
`/private/tmp/font-live-final-*.log`, with images at
`/private/tmp/font-live-final-browser.png` and
`/private/tmp/font-integrated-fallback-20260913.png`. Full typography,
native-host, IME, preformatted-text, decoration, and automatic font readiness
remain open. This bounded integration does not complete Step 5 or the overall
recovery plan.
The accepted index SHA-256 is
`71eec1a1fc2c1e1644599e375306cbfbda4e61a63037b41cce1314a354a819ba`.
There is no retained exact full-workspace predecessor: the per-path hashes,
reviewed patch, and accepted geometry evidence are the predecessor record, and
the combined clone is the candidate. The rejected blank capture's cause is
unknown.

The bounded CardTable DOM redundancy deletion is accepted. Retained CardTable
state now stands as the sole author for position, size, clip, cursor, touch,
card background, and shadow where three redundant DOM selectors were removed.
Native box sizing, borders, radii, board-level touch behavior, pile backgrounds,
and card-back paint remain open. The exact diff and final source hashes are
recorded in `/private/tmp/renderer-cardtable-dom-delete-20260913/`.

Real Hearts and Solitaire runs retain all 52 cards. Whole-Window RGBA crops are
exact; only the unrelated full-page clock box at 913,742–919,751 differs.
Trusted evidence includes Hearts selecting three cards, an invalid Solitaire
drag returning to origin, stock top z-index changing 120 to 117 after tap, and
byte-identical board-gap pixels. Focused validation is 27 tests/135 assertions;
Bun 1.4.2 passes all four gates at 3,304 tests/31,449 assertions, and the 28
Calculator PNGs match the accepted font predecessor byte-for-byte. This is not
Skia CardTable acceptance and does not complete Step 5.
