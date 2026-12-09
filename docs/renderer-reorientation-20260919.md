# Renderer reorientation — 2026-09-19

**Issue:** #2714

This is the current planning entry point for the DOM-decoupling, CanvasKit, and
Yoga work. It updates the September recovery documents after rebasing onto
`origin/main` at `6fe6311af71d3d4efd64d452409b8ba7cf7c9bf2`. Those documents remain
valuable evidence records, but their statements about the current tree must be
read through this report.

## Expanded native-desktop completion scope

The authoritative end-to-end objective is now
[`native-desktop-completion-plan.md`](./native-desktop-completion-plan.md):
complete the entire plan, verify every exit gate, and open a PR. That scope is
the whole desktop environment outside a browser, not only renderer parity or a
host for the currently supported Skia subset. It includes native bootstrap and
session restart, durable data migration and recovery, the semantic multi-root
shell, real OS input/IME/clipboard/drag/accessibility, workers and shared-memory
transport, networking, audio/media/document/web policies, every application in
the frozen `6fe6311af` roster, packaging, upgrades, diagnostics, performance,
security, browser-regression coverage, and native release verification.

The capability-admission and “supported UI” language later in this document
describes safe **interim migration stages**. It does not permit final completion
to be declared by hiding, disabling, or silently substituting unsupported apps
or features. No browser/webview may be the desktop host. Arbitrary URL handoff
and any isolated web/document content peer require the explicit policies and
domain boundaries in the linked plan; URL handoff alone is not application
parity. The first accepted browser-free Calculator remains valid evidence,
while the recommended Objective-C++/Node-API/AppKit host is still an early
feasibility gate rather than a proven implementation. Reducing the expanded
scope requires an explicit user decision; otherwise the goal remains active
until the entire linked plan is implemented and verified and its PR is open.

## Repository transition

The initial branch was `fix/compositor-transition-leak` at `3bd7941b7`. Before
rebasing, it was preserved as
`backup/special-wolverine-before-rebase-20260919`. The rebase skipped the branch
copies of #980 and #981 because those changes were already on main, and removed
the branch's cancelling CI toggle/revert pair. The resulting rebased code
checkpoint was clean and its HEAD was exactly `origin/main` at `6fe6311af` before
this documentation update.

No push was performed.

The incoming change is substantial. Relative to the initial branch HEAD, main
adds 30 commits touching 179 files. Relative to the older `b5f13660` recovery
baseline, the first-parent history contains 44 commits and the aggregate change
touches 797 files. A plan written against the recovery baseline therefore cannot
serve as a literal implementation queue without checking current code and tests.

## What is implemented now

The browser-free Calculator milestone remains accepted. The production app uses
a small lifecycle wrapper, creates an `Engine`, and passes it with the semantic
`Window` to `mountCalc`:

```ts
const engine = new Engine();
mountCalc(window, engine);
```

The view builds retained widgets and binds them to the engine's signals. It does
not receive a DOM node, Yoga node, CanvasKit surface, or native drawing context.
The same production tree is used by the CPU renderer scenarios. This is the
working seam that later work must preserve, rather than a scaffold still waiting
to be implemented.

[`Window` now extends `WindowBody`](../sdk/gui/widgets/window.ts#L50). An
application window is its own fluent content root, so code can use ordinary
widget composition directly:

```ts
window.flexCol().fill().child(toolbar).child(content);
```

Inherited widget methods style and compose the content. Named frame methods
control the renderer-owned titlebar, geometry, visibility, and frame input. The
old complaint that application code needs a separate body handle has therefore
been resolved by the current API.

Yoga and CanvasKit remain private renderer dependencies. `SceneLayout` owns the
retained Yoga boxes, while the Skia renderer owns CanvasKit surfaces, fonts,
images, layout realization, painting, and input translation. The public widget
tree crosses the boundary as typed values, snapshots, patches, commands, and
results.

The [current Yoga manifest](../vendor/yoga/manifest.json#L1) records upstream revision
`f42d532527974a4504e644f6836946ad108d4133`, with the pinned grid integration.
The old `983008…` pin and its empty-grid warning still appear in historical
status paragraphs, but no longer describe the artifact in the tree. The current
probe verifies that an empty explicit 20×20 grid with 20 pixels of padding is
60×60, including after adding and removing its only child. Current support also
includes the closed single-track auto-fill forms, max-content tracks,
min-content automatic rows, calculated tracks, column subgrid integration, and
the flex first-pass correction. Arbitrary CSS repeat/auto-fit is outside the
current closed toolkit API; it is not a reproduced regression.

## Main-branch changes that affect the plan

The renderer work since the recovery baseline is broader than Yoga and Skia:

- #971 landed a large retained-widget and DOM-boundary migration, including the
  removal of public DOM element access across the toolkit and applications. It
  did not complete overall renderer independence. It also changed many host and
  lifecycle contracts, so old call-site inventories are stale.
- #972 added selectable close effects: Fade is the default, with Burn and Dust
  available. The current behavior is not “always burn.”
- #975 split Calculator's arithmetic engine from its view and tightened the
  renderer and import gates around the current semantic API.
- #994 corrected the existing sheet choreography so the close slide is the
  time-reverse of the opening ease. Old notes that call this sheet-genie work
  unverified are superseded.
- Worker-backed canvases now commit frames through display pacing. Live minimized
  previews, occlusion stopping, overflow-scrollport clipping, and compositor
  frame scheduling were added. `Window.suspended` separately reports when nobody
  can see a window, for simulation ticks, polling, or self-paced workers.
- HMR now rebuilds an app window's content generation in place. Hosted widget
  mutations that arrive after disconnect become no-ops rather than touching a
  disposed generation.
- Emulator and engine follow-ups cancel in-flight boots, release stale resources,
  restore BoxedWine, Executor, Machines, ScummVM, and Wine paths, and commit
  frames through the compositor.
- CI moved to the Lima runners and gained engine end-to-end coverage. Product
  changes also added real Vim, renamed Weave to Spin, retained the desktop shell
  on tablets, and corrected pinned Stickies/taskbar behavior.

Display pacing and semantic suspension solve different problems. In an
illustrative lifecycle, a worker canvas draws when the display grants a frame
and acknowledges each observed worker commit back to the canvas:

```ts
canvas.onWorkerFrameDue(() => worker.postMessage({ type: "frame-due" }));
worker.onmessage = (event) => {
  if (event.data?.type === "frame") canvas.workerFrameCommitted();
};
```

A self-paced simulation watches semantic visibility instead:

```ts
window.own(effect(() => worker.postMessage({
  type: "run",
  running: !window.suspended.get(),
})));
```

Do not add a suspension loop to a display-paced worker merely because both can
reduce hidden work. The application lifecycle still owns worker creation,
errors, and termination; see the complete
[Teapot integration](../js/apps/teapot/index.ts#L36).

These compositor changes improve browser-hosted HTML-in-canvas presentation.
They do not establish a full Skia desktop or a native operating-system host.
The compositor still captures and composes browser-hosted window surfaces, and
the native-host milestone still requires a separate presentation/input adapter.

## Historical claims that must not drive new work

The following old statements are now superseded:

- The browser-free Calculator, retained Yoga layout, Skia painting, and concrete
  Calculator renderer are implemented and tested. They are not upcoming
  foundation milestones.
- The Yoga empty explicit-grid padding defect is fixed in the current `f42d`
  artifact and has a generated-WASM regression. It is not the next fix.
- Run close already routes through shared destruction policy, and the closed
  `noCollapse` frame option replaced the old collapse-control stylesheet route.
  However, Run-specific presentation selectors still exist in
  `base-styles.ts` and `window-frame-renderer.ts`; do not claim that all Run
  special cases have been removed without a fresh generic-policy replacement
  and regression evidence.
- The sheet close/genie correction is merged in #994. Reopen it only for a new
  reproduction against current main.
- Progress indeterminate presentation, StatusBar defaults, data-table header
  defaults, authored Window geometry, font integration, and several paper-state
  ownership slices landed after earlier “pending” paragraphs were written.

The original outcome remains unchanged: shared semantics belong above renderer
adapters; DOM and Skia realize those semantics; concrete browser, Yoga,
CanvasKit, and vendor objects remain private; unsupported host features produce
explicit admission or operation results.

## Verified current gaps

These gaps are present in current source or explicitly bounded by current
acceptance evidence:

1. **Editing and IME admission.** The canvas UI environment explicitly reports
   `inText: false`; it has no editable-widget host. The native replacement probe
   did not establish portable composition cancellation or undo preservation.
   The dormant protocol fields are requirements, not implemented capability.
2. **Text behavior.** Skia Paragraph explicitly rejects preformatted whitespace
   modes and emergency/alternate word breaking. Full decoration, automatic font
   readiness, complex shaping/fallback breadth, and real IME coverage remain
   unaccepted.
3. **Layout.** The Yoga adapter explicitly rejects stack layout. Genuine
   minimum-inline/min-content column contribution remains unfinished in the
   pinned grid integration. New syntax should not be exposed until native and
   DOM behavior can be stated and tested.
4. **Paint and recipes.** Skia explicitly rejects per-side non-solid borders,
   texture/mask-image paint, and 3D transforms. Typed paper appearance is owned,
   but full Skia paper body/chrome/scrollbar/pointer-capture parity is not.
   CardTable's redundant DOM state was removed, but that did not add Skia
   CardTable parity. Tabs and segmented controls need a fresh current-tree audit
   before their older pending status is acted upon.
5. **Capability admission and cleanup.** DOM supports native surfaces that Skia
   cannot realize. Current Skia command handling still contains generic
   unsupported-command exits. Required capabilities need mount-time admission;
   optional operations need typed rejection; partial construction, stale async
   completion, context loss, and ID reuse need exact cleanup evidence.
6. **Desktop and native host.** The semantic app tree and browser compositor are
   much further along, but the full desktop has not been demonstrated through a
   Skia backend, and no live native window host runs the supported UI without a
   browser/webview.

The direct current-source evidence is:

- [`canvas-ui-environment.ts`](../sdk/platform/renderer/canvas-ui-environment.ts#L102)
  explicitly marks editable canvas input unsupported;
- [`skia-paragraph.ts`](../sdk/platform/renderer/skia-paragraph.ts#L48) rejects
  emergency word breaking and preformatted whitespace;
- [`yoga-layout.ts`](../sdk/platform/renderer/yoga-layout.ts#L168) rejects stack
  layout, while [the vendor source record](../vendor/yoga/SOURCE.md#L31)
  identifies remaining minimum-inline contribution work;
- [`skia-painter.ts`](../sdk/platform/renderer/skia-painter.ts#L252) rejects
  per-side non-solid borders and
  [texture/mask paint](../sdk/platform/renderer/skia-painter.ts#L541), while
  [`paint-transform.ts`](../sdk/platform/renderer/paint-transform.ts#L6) rejects
  3D rotation;
- [`skia-renderer.ts`](../sdk/platform/renderer/skia-renderer.ts#L1270) still has
  generic unsupported widget-command and
  [frame-command](../sdk/platform/renderer/skia-renderer.ts#L1498) exits;
- the fixed empty-grid behavior is executable in
  [`check-yoga-grid.mjs`](../scripts/renderer/check-yoga-grid.mjs#L301), and its
  rationale is preserved in
  [`GRID-PATCH.md`](../vendor/yoga/GRID-PATCH.md#L125).

An explicit rejection is preferable to a silent partial implementation. Some
listed features may remain unsupported if the capability matrix classifies them
that way and production callers handle the result.

## Revised execution order

### 1. Refresh the changed-contract matrix

Inventory the current `WidgetKind`, command, frame, input, and native-surface
contracts after #971 and its follow-ups. For each operation record:

- the shared semantic owner;
- DOM observation or execution behavior;
- Skia realization or explicit rejection;
- required host services and lifetime;
- production callers;
- tests for success, failure, reentry, disposal, and stale completion.

Add cross-adapter tests for command kinds introduced or changed since the
September recovery audit. Delete stale matrix rows and update the three
historical documents only by annotations or links, preserving their evidence.

Acceptance requires every current command to have an owner and a declared
result on both adapters. No required command may reach a late generic
“unsupported command” throw. Import/type gates must continue to reject native
objects and browser APIs across the semantic boundary.

### 2. Take bounded toolkit slices selected by production demand

The first implementation slice after the matrix should be preformatted
whitespace plus emergency breaking. It has verified production demand in
[Mail's preview](../js/apps/mail/view.ts#L186),
[Archiver's text preview](../js/apps/archiver/view.ts#L306),
[Machines console output](../js/apps/machines/vm-view.ts#L228), and
[desktop icon labels](../sdk/gui/widgets/desktop-icon-label.ts#L6). Build fixtures
from those actual compositions, with shared measure/paint semantics, DOM
reference geometry, Skia CPU output, and no application-specific renderer
branches. Stack layout should follow only when a current production caller or a
required contract justifies it. Paper/CardTable paint and any Tabs/Segmented
differences likewise require a current-main reproduction. Do not add arbitrary
CSS breadth because an old plan listed it.

Acceptance for each slice requires one shared semantic contract, DOM reference
evidence, Skia/CPU evidence or explicit capability rejection, lifecycle cleanup,
and unchanged Calculator geometry and behavior. Visual claims require inspected
artifacts with the full expected contents enumerated.

### 3. Integrate editing capability admission

Define the editing session that owns value, selection, composition, replacement,
acknowledgment, undo policy, and disposal. Admit only behavior a host can prove.
Initially supported composition defer/reset behavior may coexist with typed
rejection of composition cancel or undo preservation.

Acceptance requires trusted browser input and real IME coverage where the host
claims IME support, plus stale-session, remount, replacement acknowledgment,
selection, failure, and disposal tests. Synthetic composition events alone are
insufficient.

### 4. Demonstrate renderer-independent desktop integration

Run normal application launch, activation, ordering, modality, menus, dialogs,
popovers, viewport changes, persistence, global/local keyboard routing, and
multi-window lifecycle through declared renderer services. Keep the browser
compositor path as one host rather than treating it as proof of every host.

Acceptance requires representative apps through both DOM and opt-in canvas
paths, multi-window and multi-environment coverage, no application-name policy
inside shared renderer layers, and explicit unsupported results for unavailable
native surfaces.

### 5. Implement a live native host

Select a native surface/window/input integration only after the capability
matrix and desktop service requirements are stable. The adapter must present the
same Calculator and supported retained UI without a browser/webview.

Acceptance requires real native resize, scale, pointer, keyboard, close,
scheduling, asset/font loading, failure, and cleanup behavior. Calculator code
must remain unchanged, and concrete native handles must stay behind the adapter.

## Current verification

The reoriented main tree was checked with Bun 1.4.2:

- the focused renderer/Calculator set passed 181 tests and 866 assertions;
- `bun run lint`, `bun run format:check`, and `bun run typecheck` passed;
- all five browser-free CPU Calculator scenarios passed and emitted 28 PNGs;
- the arithmetic image was inspected and contains the complete frame, display,
  four-column keypad, all 19 controls, and the wide zero key;
- the direct current Yoga grid probe passed, including
  `emptyGridTracksAndRemoval`, and the focused Yoga/Skia grid tests passed 23
  tests with 365 expectations.

The full `bun test` subsequently finished with 3,465 passes, zero failures,
38,296 assertions, and 500 files in 67.30 seconds. All four repository gates are
therefore green on Bun 1.4.2. Logs, the full first-parent history, and the changed
path inventory are under `/private/tmp/renderer-reorientation-20260919/`.

No fresh browser session, emulator/engine end-to-end suite, or live native-host
test was run for this reorientation. No latest-upstream dependency/version search
was performed; this report audits the versions pinned in the repository. Before
the next vendor change, recheck current upstream Yoga and CanvasKit releases and
source, preserve exact provenance, and rerun the native/generated-artifact
fixtures. That freshness check is a prerequisite for changing a dependency, not
a reason to delay accepting this rebase and current-tree report.

Before implementation is declared ready, run all four repository gates, the
focused contract tests for the changed slice, the full aggregate, all relevant
browser/engine journeys, and the five CPU Calculator scenarios. Compare existing
UI against a known-good revision and inspect every expected element. A passing
partial raster, a browser compositor improvement, or one adapter's behavior is
not evidence that the full renderer or native-host milestone is complete.
