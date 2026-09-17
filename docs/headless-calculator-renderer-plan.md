# Renderer independence and Yoga/Skia implementation plan

Execution update: the approved
[renderer correction plan](renderer-correction-plan.md) now governs active
implementation and supersedes this document's original sequence where they
differ. [Renderer recovery status](renderer-recovery-status.md) is the
authoritative accepted-progress record. The outcomes and historical research
below remain required context. The 2026-09-07 correction explicitly permits
native-control delegation under shared semantic contracts and incorporates the
PocketJS findings. The browser-free calculator milestone is accepted; full
text/IME integration follows later.

Written 2026-09-06 against `b5f13660ea176af97d057827889a18869ca19f43`.
Companion evidence: [renderer independence audit](renderer-independence-audit.md).
This document preserves the original plan and chronology; consult recovery status
for completed slices and remaining work.

## Outcome and milestone order

The first deliverable is the real calculator window rendered to pixels by a Bun
process, with current Yoga and Skia dependencies and working scripted input. Subsequent
milestones generalize that implementation, remove the remaining browser coupling,
and make the existing desktop selectable between DOM and canvas rendering.

| Milestone | Demonstrable result | Primary audit findings |
| --- | --- | --- |
| 1. Browser-free calculator | A CLI renders the actual calculator window to PNG; pointer and keyboard scenarios update its display and pixels | F1–F4, F7, F9, limited to the vertical slice |
| 2. Reusable toolkit backend | Shared widgets, surfaces, and environment services work in headless and browser canvas hosts | Complete toolkit portions of F2–F5, F7, F9 |
| 3. Renderer-independent desktop | Window and shell policy run against a semantic host; opt-in canvas desktop launches supported apps | F3–F6 and global-input integration |
| 4. Capability boundary completion | Vendor/native features have explicit, typed contracts and supported/unsupported behavior | F8 and capability-specific follow-up audits |
| 5. Live native host | A separate native presentation/input adapter runs the same calculator and supported UI | Host-specific work after the headless backend exists |

**First-milestone default:** “without a browser” means CPU rendering and scripted
interaction from a command-line process. It does not require a native OS window.
The CLI must not launch Chromium, use a webview, run a local server, install a DOM
emulation library, or populate fake `document`, `window`, canvas, or animation-frame
globals. Browser screenshots are allowed as comparison evidence only; they are
not part of the headless execution path.

Milestone 1 includes its necessary boundary fixes. There is no preceding milestone
to reorganize the whole repository or finish every audit finding. Milestones 1–3
are the committed implementation sequence proposed here; 4 describes the next
bounded contract work, while 5 is a separately scoped follow-up rather than an
implicit requirement for declaring the calculator rendered.

## Grounded starting points

- `js/apps/calc/view.ts` exports `mountCalc(Window, Engine)` and contains the
  existing view, signal bindings, named actions, and keyboard mapping;
  `js/apps/calc/engine.ts` holds the engine, keypad layout, and key dispatch.
  Use this production code, not a second calculator or a hard-coded picture
  of one.
- `js/apps/calc/index.ts` supplies desktop lifecycle through `toolkitApp`. The
  first milestone hosts the production calculator view directly; launching the
  full registry and desktop lifecycle belongs to milestone 3.
- A recording-renderer probe constructs `new Engine()`, mounts a semantic
  Window, then calls `mountCalc(window, engine)`. The order matters: view
  construction issues `set-key-handler` and `set-title` commands and currently
  requires an already mounted root.
- The resulting tree has 19 keypad buttons, a display label, a four-column grid,
  a window body, titlebar/title label, and close/minimize/collapse controls.
  The zero key spans two columns. The production window disables resizing and
  maximizing; preserve those choices.
- The calculator uses VT323: `displayFont()` resolves to VT323 today, as does
  its normal UI font. Font metrics, operator glyphs, and bold synthesis must be
  deliberate rather than inherited from an arbitrary system font.
- The old scaffold is on `origin/v2-phase0`; the complete Yoga vendor and older
  renderer/headless test infrastructure exist in earlier history, including
  `edff07e1f`. The old JSX runtime, CSS parser, and app wrapper are superseded.
  Treat every other module as reference material to evaluate, not a design or
  dependency requirement. Reuse an algorithm only when it fits today's contracts
  and passes current tests; replacement or deletion is equally valid.
- A local feasibility probe already loaded the historical raw CanvasKit 0.40.0
  loader with explicit WASM bytes, called `MakeSurface(64, 64)`, and encoded a
  240-byte PNG in Bun with browser globals absent. The historical Yoga fork
  produced a 100px two-column span in a 200px four-column grid. This verifies
  the historical approach's feasibility, not compatibility with current releases,
  calculator rendering, or visual parity. Repeat the probe with selected current
  dependencies before relying on it for implementation.

### Dependency policy and current research

Use the latest stable upstream releases available when implementation starts,
then pin exact versions and integrity hashes for reproducible vendoring. Do not
use floating `latest` references at build/runtime. Recheck release metadata at
that point; a version recorded in this plan is a dated observation, not a reason
to choose an older release. Apply this policy to newly introduced dependencies
and their adapters; unrelated repository-wide upgrades are outside this task.

As checked on 2026-09-06:

| Dependency | Current published release | Source |
| --- | --- | --- |
| `canvaskit-wasm` | 0.42.0 | [Publisher's npm package](https://www.npmjs.com/package/canvaskit-wasm) |
| `yoga-layout` | 3.2.1 | [Upstream releases](https://github.com/react/yoga/releases), [publisher's npm package](https://www.npmjs.com/package/yoga-layout) |

Grid support is required from milestone 1. Do not substitute flex rows or a
calculator-specific placement algorithm for a grid layout engine.

Current upstream `main` contains `Display.Grid` and `GridTrackType` in the
[generated JavaScript enums](https://github.com/react/yoga/blob/main/javascript/src/generated/YGEnums.ts),
and grid placement/track setters in the
[C API implementation](https://github.com/react/yoga/blob/main/yoga/YGNodeStyle.cpp).
This establishes that grid-related work has reached upstream source, but does
not establish working end-to-end support or inclusion in the published package.
The inspected `CalculateLayout.cpp` and `wrapAssembly.ts` did not establish a
grid layout dispatch or callable grid setters. No current upstream grid build
has been executed in this audit; source pages can also represent different
cached revisions. Verify a single pinned checkout, its engine, JS/WASM bindings,
and executable layout results before choosing it.

Dependency selection must first test the latest official release for the required
grid behavior. If the release lags a working upstream implementation, build and
vendor a verified current upstream commit, pinning its exact SHA, toolchain,
licenses, and artifact hashes. If upstream remains incomplete, evaluate current
grid work against the current upstream baseline and document the missing engine
or binding changes and maintenance cost before selection. Do not restore v2's
binary or assume its fork is suitable. A failure to obtain working grid support
blocks dependency acceptance; it does not reduce the grid requirement.

The first milestone must prove four equal columns, automatic row placement,
column spans, gaps/padding, intrinsic row sizing, nested flex/grid layouts, and
correct relayout after content, child order, and width changes. Include generic
fixtures with unequal child heights and spans crossing row boundaries, beyond
Calc's two-column zero button. Inventory the complete existing toolkit grid
contract and callers in 1B; milestone 2 must cover that full contract. Record
unsupported CSS Grid features explicitly without claiming full CSS conformance.

The selected pinned source now includes an accepted bounded calculated-track
extension. It represents a linear track as a percentage coefficient plus a
point offset inside the native Grid engine, resolves intrinsic-container
percentages in the engine's second sizing pass, and clamps negative used track
sizes. Dedicated C/Wasm setters cover template and automatic columns and rows;
legacy one-float and unsupported nested minmax paths reject calculated input
instead of discarding its offset. Acceptance is base 849 plus four maintained
native regressions (853 total), the 718-case upstream replay, real adapter/Grid
fixtures, and the full repository gates recorded in
`/private/tmp/renderer-step6-parent-viewport-grid-final-20260908/EVIDENCE.md`.
This acceptance covers linear calculated tracks only; required column subgrid
and broader CSS Grid syntax remain separate work.

## Architectural rules

1. Keep the existing retained kernel, signals, fluent widgets, and
   `WidgetRenderer` protocol. Design against current library APIs and the audited
   requirements; historical algorithms are optional implementation references.
2. Shared defaults, layout values, paint values, input samples, ownership, and
   policy are neutral code. Native elements, CanvasKit objects, Yoga objects,
   filesystem reads, and OS events remain private to their implementations.
3. The browser host, CPU host, and later native host supply explicit services.
   Importing a backend must not register it or replace another backend.
4. Define a shared semantic meaning once. Do not duplicate Button recipes,
   theme palettes, or window/body interpretation in separate backends.
5. No app detection in shared layers. Renderer branches may dispatch on a
   semantic widget kind, never the calculator name, title, ID, or import path.
6. Keep native DOM controls inside the DOM renderer where appropriate. Their
   observable behavior must satisfy the same contract as canvas controls.
7. Unsupported behavior must be explicit. Required milestone-1 operations fail
   the run if unsupported; later galleries show diagnostic placeholders for
   deferred widget capabilities. Never silently omit required content.
8. Generated engines remain vendored and lazily loaded. Preserve the no-build
   production app path, relative asset URLs, and offline operation.

## Milestone 1 — Render and operate Calc without a browser

### Deliverable

Add a CLI entry point and package script:

```sh
bun run render:calc -- --out /tmp/yore-calc --scale 1
bun run render:calc -- --out /tmp/yore-calc-2x --scale 2 --scenario arithmetic
```

The output directory contains PNG frames and `result.json`. The default run
produces an initial frame and a frame showing `3` after clicking `1`, `+`, `2`,
and `=` through hit testing. The JSON records logical/pixel dimensions, final
display, semantic IDs and measured rectangles, scenario results, and unsupported
operations. Exit nonzero on initialization, asset, layout, paint, or assertion
failure. Frames are generated artifacts, not committed PR screenshots.

Use an initial 320×480 logical-pixel target, with the calculator positioned at
(16, 16). Preserve its authored 200px content width and derive outer window height
from content plus chrome. These are harness parameters, not renderer constants.
Support scales 1 and 2 initially, with geometry always expressed in logical pixels.

### 1A. Make the scoped boundary checks reliable

- Fix app/program no-DOM wrappers to detect launch errors, termination, and
  compiler/configuration failures. Clearly distinguish filtered caller checks
  from a successful strict neutral compile.
- Add a strict no-DOM project for the calculator view, kernel/widgets it imports,
  shared renderer contracts/defaults, and the neutral Skia implementation.
  Exclude concrete browser and CLI filesystem hosts by architecture, not by
  suppressing their diagnostics after compilation.
- Add AST import checks for this dependency graph, including transitive contract
  imports, re-exports, mixed type imports, and literal dynamic imports. Fail on
  imports of DOM renderer realization or browser-only host modules.
- Exercise the slice in a clean subprocess with no browser shims. Keep the
  existing GUI no-DOM gate. Worker-global types do not establish runtime support;
  the real process test is required.

Acceptance: missing compiler/config tests fail correctly; the actual selected
neutral graph compiles without filtered diagnostics and imports in Bun.

### 1B. Select, validate, vendor, and type current dependencies

- Recheck the latest stable CanvasKit and official Yoga releases, read their
  current API/type declarations and release notes, and pin the chosen versions.
  Apply the grid dependency selection above if the released Yoga package is
  insufficient. Vendor matching loader/WASM assets through reproducible recipes. Record package integrity, artifact hashes, licenses, source revisions
  where available, and rebuild instructions. Do not copy v2's generated bundles.
- Run fresh compatibility probes for Bun CPU surfaces, PNG encoding, font loading,
  Yoga sizing, box sizing, flex behavior, and native grid placement/track sizing. The
  historical smoke test is not evidence that the new versions pass.
- Inventory every grid property in the toolkit and its concrete callers; map
  them to engine and JS/WASM APIs and executable conformance fixtures. Verify
  actual placement and dimensions, not just the presence of grid enums/setters.
- Prefer the current libraries' supported initialization paths. Keep browser and
  Bun loader entry points distinct only where current packaging requires it.
  Pass WASM bytes explicitly in the CPU host when supported; avoid global
  `__pcuiCanvasKit` injection and runtime npm imports.
- Use the selected releases' official TypeScript declarations behind a narrow
  adapter. Keep native/vendor types private. Do not preserve historical `any`
  stubs or hand-edit generated JavaScript/WASM.
- Source fonts from the current application's assets or documented upstream font
  sources, checking version, license, glyph coverage, and metrics. The old VT323
  file is a comparison reference, not the default input. Register the same
  selected face in the DOM comparison harness and keep font loading outside apps.
- Record a short reuse assessment for historical layout, paint, hit testing,
  asset caching, and scheduling: retain/adapt/replace, the reason, and tests that
  justify it. Current APIs and correctness take precedence over preserving code.

Acceptance: an offline Bun smoke test using freshly selected, pinned dependencies creates a
CPU surface, paints text, encodes PNG, and computes flex and semantic grid layout
using only vendored assets. No historical fork or generated bundle is required.

### 1C. Establish shared defaults and explicit frame/content layout

- Introduce neutral typed default recipes and a resolver under the renderer's
  shared code. Initially cover only the ordinary boxes/text/buttons and window
  chrome required by Calc. Move those existing defaults out of DOM-only CSS;
  update DOM lowering to consume the same definitions in the same change.
- The resolver combines inherited typography/colors, kind/recipe defaults,
  authored state, and active refinements. Preserve current selected-versus-hover
  precedence, disabled behavior, explicit overrides, and alpha compositing.
- Provide numeric light/blue and dark/blue theme snapshots using the existing
  theme values. Their source is shared typed data; browser CSS variables become
  a projection for the migrated values, not a second independently edited palette.
- Resolve VT323 metrics, line height, letter spacing, baseline alignment, and
  synthetic bold consistently for measurement and painting. Explicitly check
  `±`, `÷`, `×`, `−`, digits, decimal points, and `Error`.
- Make the calculator's content styling explicit on `window.body`. Today the
  DOM renderer redirects application-window layout/paint to an invisible inner
  body container (`dom-renderer.ts:2412`, `:2508`, `:4096`). The new view must
  express its padding, gap, and content width on the semantic body, and return
  its owning Window as before. Use the same updated view in production DOM and
  the headless host.
- Window chrome sizing and paint belong to the semantic frame contract/shared
  defaults. Canvas must not clone the invisible DOM body container. Preserve
  legacy window-style forwarding for unconverted callers only until milestone 2;
  prohibit new callers and remove it when that migration completes.

Acceptance: the calculator's authored tree identifies what is the frame and what
is content; both renderers resolve the same default and authored styles. DOM
calculator screenshots and geometry remain consistent with the pre-change app.

### 1D. Implement the retained Yoga/Skia renderer slice

Add `SkiaWidgetRenderer` beneath `sdk/platform/renderer/`, backed by a private
retained realization map keyed by existing `WidgetId` values. Its public protocol
remains `mount`, `apply`, `command`, `whenReady`, and `unmount`.

- **Layout:** map typed `LayoutState` to current Yoga APIs, supporting column/row
  layout, equal-column grids, column span, padding/gap, grow/shrink, absolute
  positioning, intrinsic text sizing, minimum/maximum constraints, and the typed
  percentage/calculated lengths required by the titlebar. Use the selected
  engine's grid track sizing and placement APIs, preserving semantic parentage
  and IDs. Pass the mandatory grid fixtures from dependency selection through
  the real renderer as well as the standalone engine. Do not emulate grids with
  private flex-row nodes.
- **Painting:** draw fill/border/outline, inherited text, alignment, clipping,
  opacity, and the titlebar's repeating gradient and control marks. Resolve
  `windowTitleLabel` as actual title text; it is not an ordinary `content.text`.
- **Retained updates:** apply layout/paint/content/control patches to existing
  realizations. Reorder existing children without recreating their Yoga state.
  Distinguish release/detach from disposal; free resources only at the correct
  lifecycle transition.
- **Scheduling:** coalesce invalidations. The CPU host advances a deterministic
  clock and requests frames explicitly; it never uses global rAF. A measurement
  command flushes pending state and layout first. Capture waits for fonts/assets
  and the committed frame, not a fixed sleep.
- **Frame slice:** implement title, key-handler registration, active/visible state,
  geometry measurement/placement, and collapse for the semantic application-window
  kind. Close/minimize controls emit existing semantic frame intents; the
  isolated host applies simple single-window policy and records them. General
  desktop stacking, docking, and effects remain deferred.
- **Lifecycle:** dispose fonts/paints/images/surfaces according to ownership;
  release Yoga nodes, pending jobs, captured pointers, and callbacks on teardown.
  Asset completion after disposal must not publish a frame.

Acceptance: an actual Calc tree renders all 19 keys, the display, title, and
enabled frame controls. No required operation is a no-op placeholder.

### 1E. Host the actual calculator and route input

The host owns asset reads, the Skia surface, logical size/scale, clock, and input
dispatch. The application owns its existing engine and view.

Startup order is explicit:

1. Load vendored engines and font bytes; create the render environment.
2. Create the semantic Window with the production calculator frame options and
   visible state. Share those options with the desktop entry point in a neutral
   app-local definition so the two hosts cannot drift.
3. Construct `new Engine()`, mount the Window into `SkiaWidgetRenderer`, then
   call `mountCalc(window, engine)`.
4. Build the real view, flush its patches, activate the isolated window, wait for
   readiness, perform layout, and render the first frame.
5. Feed scripted input, render after committed updates, then dispose the mounted
   root. Its existing owner cleanup also disposes view effects.

The harness may locate a button by semantic label to obtain its rectangle, but
must send pointer move/down/up at that rectangle through the renderer's hit
testing. It must not call `Engine.digit`, `dispatchKey`, or widget callbacks to
fake successful UI input. Keyboard samples pass through the stored window key
handler and existing view keymap. Read the exposed engine display only as an
assertion/result, not as the source of painted text.

Implement click cancellation, disabled suppression, focus, pointer capture,
hover/pressed state, and Tab traversal for the supported buttons. Define keyboard
dispatch order to avoid duplicate Enter activation: focused-control local
navigation first, then the window keymap, then an unconsumed control default
action. Preserve the calculator's Enter-to-equals behavior.

### 1F. Acceptance suite

All of the following are required to call milestone 1 complete:

- Offline, browser-free initial render with `0`, all 19 keys, the two-column zero
  key, operator symbols, titlebar, and frame controls visible.
- Pointer-driven `1 + 2 =` produces display `3` and changed display pixels.
- Keyboard-driven `7 * 8 Enter` produces `56`; no duplicate key activation.
- Clear, decimal entry, negate, percent, chained operations, and divide-by-zero
  preserve the existing engine behavior; divide-by-zero renders `Error`.
- Pending operator highlight, hover, press, and focus use shared state precedence.
  Clearing/equals removes the pending highlight correctly.
- Geometry is non-overlapping and contained; the zero key spans precisely two
  tracks plus their intervening gap. Layout remains unchanged when only the
  displayed digits change within its supported display width.
- Scale 2 doubles backing dimensions while preserving logical hit rectangles.
  Light/dark scenes both load the intended fonts and colors.
- Close/minimize/collapse produce generic frame intents and the host's documented
  state transitions. No calculator-specific frame code exists in the renderer.
- Repeated mount/use/dispose returns live Yoga/Skia resource counts to baseline;
  no callbacks or frame work fire after disposal. Two independent calculator
  instances do not share engine state.
- The same production view still runs correctly through the DOM host.

Use precise geometry assertions with at most 1 logical pixel of DOM/Skia rounding
variance. Compare non-text flat-color interiors directly. Text comparison checks
glyph coverage, placement, baseline, and clipping, with a reviewed rasterization
diff rather than a whole-image percentage that can hide missing controls. For
same-backend fixtures, compare decoded RGBA pixels rather than PNG compression
bytes. Keep verification images in temporary output/R2, following repo policy.

The milestone must include a browsable set of generated PNGs and machine-readable
scenario results. A successful engine unit test or RecordingRenderer snapshot
alone is not sufficient.

## Milestone 2 — Generalize the backend and complete toolkit separation

Extend the proven slice to Box/Row/Column/Grid/Label/Button/Icon/Image plus
scrolling, surfaces, menus, and representative composed widgets.

- Introduce an explicit `UiEnvironment` capability object carrying target
  geometry, preferences/theme, scheduling, asset/font services, keyboard routing,
  and semantic root mounting. Renderer-native targets and vendor objects stay
  outside this interface. Mounted widgets inherit the owning environment.
- Replace ambient `mountWidget(root)` selection with explicit environment-owned
  mounting. Detached menus/popovers/surfaces receive a context from their owner
  or the shell host. Migrate all callers; do not leave a hidden browser fallback.
- Move browser implementations of viewport, media queries, font readiness,
  persistence selection, and event translation into explicit bootstrap adapters.
  Replace text-control rAF polling with owned mount/readiness subscriptions.
- Finish shared recipe/default extraction for ordinary toolkit widgets. Complete
  the migration of Window content styling to its semantic body and delete DOM
  root-to-hidden-body style forwarding. Preserve fluent widget composition.
- Replace outside-press DOM ID paths with semantic widget/surface identities and
  ownership exclusions. Menu nesting and trigger exemptions must work without
  string prefixes such as `yore-context-menu-`.
- Extend Yoga/layout coverage for scrolling, overflow, wrapping, relative sizing,
  and the remaining gallery layouts. Complete native grid coverage for the
  inventoried toolkit contract, including its sizing, placement, alignment, and
  dynamic update semantics. Missing engine behavior blocks the affected feature;
  the historical grid fork has no preferred status.
  Implement raster images, semantic glyphs,
  and the existing closed Canvas/VectorCanvas value protocols incrementally;
  never expose a drawing context to apps.
- Add a browser canvas host that uses the same renderer with a canvas surface
  and forwards native inputs as value samples. Use GPU presentation when
  available with the existing software path as fallback. Keep all browser APIs
  in this host and continue to run headless tests on CPU.
- Build a dual-renderer gallery from shared widget construction functions.
  Exercise retained reorder/detach, resize, scrolling, menus, focus traversal,
  input consumption, and independent targets. Add shared behavior conformance
  fixtures rather than only testing emitted semantic events.

Acceptance: GUI construction and its neutral imports compile/run without browser
globals; browser and headless environments are explicit and independently owned;
gallery geometry/input tests pass; no duplicate recipe definitions or global
renderer registration remains. Unsupported native capabilities are visibly
labeled, and the calculator remains fully supported with zero unsupported calls.

## Milestone 3 — Invert window/shell policy and add opt-in canvas desktop

- Introduce a renderer-independent window identity and frame-service contract for
  registry, window manager, dialogs, and lifecycle code. Keep native interning,
  element discovery, MutationObservers, and native frame attachment private.
- Migrate policy consumers from the concrete `WindowHandle` class and `instanceof`
  checks. Replace CSS frame snapshots with typed authored geometry preserving
  unset, auto, percentage, and computed values. Replace `classNames` options with
  finite semantic roles/appearance state.
- Route app/window creation through the selected semantic host; remove concrete
  renderer imports and style-provider registration from `gui-app`/`app-mount`.
  Keep DOM host configuration solely in browser bootstrap.
- Route keyboard/pointer context through semantic focus/hit state. Global games,
  shortcuts, popovers, and taskbar policy must not determine in-text/in-control
  state by inspecting a canvas element's native ancestors.
- Migrate shell desktop/taskbar/menu/dialog styling to shared values where the
  canvas host needs it. Represent modality, ownership, stacking, and capture
  explicitly. Existing application lifecycle, singleton/instance-key behavior,
  and close/quit cleanup remain policy above the renderer.
- Add an explicit `?backend=canvas` browser boot mode only after basic shell and
  window lifecycle coverage passes. Keep DOM as the default. Initialize one
  chosen environment before launching apps; never silently mix backend mounts.
- Start desktop acceptance with Calc and other capability-light apps selected
  from the supported-widget matrix. Unsupported apps display an honest capability
  message; a partially painted window does not count as launch success.

Acceptance covers launch, close/reopen, focus/raise, minimize/restore, collapse,
maximize/snap geometry, multiple windows, menus, dialogs, taskbar identity, viewport
resize, and teardown. Run policy tests against a fake frame host and both real
backends. Use known-good DOM captures and the repository's shell comparison
workflow for changes affecting existing browser behavior.

## Milestone 4 — Finish capability contracts without claiming unsupported parity

Audit and migrate one capability family at a time: PDF first (the confirmed
vendor-object handoff), then rich/code editing, media/camera, web views,
spreadsheets/slides, and engine/emulator surfaces.

- Replace vendor objects passed through `unknown` with owned domain identities
  and request/result APIs. PDF apps request pages, navigation, search, and
  cancellation; adapters own pdf.js objects, text-layer construction, canvases,
  observers, and rendering work.
- Preserve legitimate document formats such as HTML. Remove implementation
  choreography from apps rather than banning domain data because it resembles
  browser content.
- Define capability availability before construction and explicit asynchronous
  error, cancellation, and disposal behavior. Typed opaque resources must have
  concrete ownership and operations; they are not renamed native handles.
- Add a non-DOM fake implementation to verify each contract independently of
  its browser adapter, then add Skia support only where that milestone explicitly
  includes it. Keep unsupported editing/media/web capabilities visible.
- Extend neutral graph/type checks to all these contracts and update the audit
  finding status with test evidence as each migration completes.

Completion of a contract migration does not imply canvas implementation parity.
Native text editing, selection, clipboard, IME, and accessibility need dedicated
acceptance criteria before those features can be declared usable.

## Milestone 5 — Native presentation follow-up

A live native window is a separate host adapter around the already tested
renderer. It must supply surface presentation, input, viewport/scale, asset
loading, scheduling, and platform preferences without changing calculator code.
Select the native windowing integration in a separate design after the headless
and browser canvas hosts establish the required interface. Native window-manager
integration, clipboard, IME, accessibility, packaging, and distribution are not
silently bundled into milestone 1.

## Interface changes and compatibility

| Boundary | Planned change | Compatibility rule |
| --- | --- | --- |
| Widget authoring | Shared typed recipes and explicit Window body styling | Same production view on both backends; migrate callers before removing compatibility lowering |
| Renderer protocol | Retain snapshot/patch/event/command contract; add only missing semantic operations required by real callers | No raw nodes, CSS declarations, or generic native-call escape hatch |
| Mount/environment | Explicit owned services and mount selection | Migrate surfaces and app bootstrap; imports do not choose a backend |
| Geometry/theme/fonts | Typed logical units, shared theme values, explicit backend font readiness | No computed-style dependency in neutral code; DOM projects shared values into CSS |
| Dismissal/input | Semantic surface/widget identities and focus context | Preserve propagation, control defaults, and nested popup behavior |
| Window policy | Stable semantic identity plus frame service | Preserve registry identity, caching, authored geometry, and close/quit semantics |
| Vendor capabilities | Owned domain resources and typed commands/results | Keep vendor objects and native rendering steps in adapters |

No broad package reorganization, second reactive runtime, wholesale branch merge,
or import-path rename is needed. Put neutral shared renderer code next to its
contracts and declare it in the strict neutral graph; keep platform-to-program
dependency restrictions intact.

## Validation, rollout, and review boundaries

Each change should be a reviewable unit with its own relevant tests and any
required DOM visual evidence. For milestone 1, use this implementation order:

1. Reliable gates and a strict calculator dependency slice.
2. Current dependency selection/compatibility probes, vendoring, and font smoke test.
3. Shared calculator/chrome defaults and explicit body semantics, with DOM parity.
4. Retained Yoga layout, Skia paint, commands, input, and resource ownership.
5. Actual calculator CLI, scenarios, output frames, and first-milestone acceptance.

These are work units within the first milestone, not alternative definitions of
completion. Do not merge a nominally finished calculator milestone that only
renders a button or omits window chrome.

Before pushing implementation, run `bun run lint`, `bun run format:check`,
`bun run typecheck`, and `bun test`, plus the new headless scenarios and relevant
browser comparisons. Capture browser evidence only through repository-pinned
agent-browser; always use the prescribed user/saver/welcome parameters. Keep PNG
verification artifacts out of the source tree, upload review images per repo
policy, and attach labeled links to implementation PRs.

Keep DOM as the production default throughout. Add CI for the headless path
without browser installation, network access, or a display server. On failure,
save the semantic tree, resolved style/layout data, input trace, and PNG frames
so missing paint and incorrect state can be distinguished. Do not hide failures
by changing thresholds or refreshing expected results automatically.

## Risks and required responses

| Risk | Response |
| --- | --- |
| Released Yoga or upstream bindings lack working grid support | Verify a pinned current upstream build; if incomplete, assess current grid work and required engine/binding changes. Block dependency acceptance until grid fixtures pass; no flex-row substitute or old binary |
| New library APIs differ from v2 | Revalidate loaders, text metrics, resource disposal, and layout behavior using the selected release; replace historical code where current APIs offer a better implementation |
| Browser/Skia font metric differences | Share font bytes in comparison fixtures; measure with the painting font; test glyph coverage and text bounds separately from rasterization |
| Recipe extraction changes current UI | Move defaults with DOM parity checks and override/state tests; no independently maintained Skia copy |
| Window styles secretly apply to body content | Express Calc content on the semantic body in milestone 1; migrate the remaining callers and delete forwarding in milestone 2 |
| Emscripten loader assumes DOM or Node facilities | Separate host entry points and inject bytes/services; no global shims and no hand-edited generated vendor bundles |
| Async assets or frame scheduling leak after disposal | Owned readiness/cancellation, deterministic clock tests, resource counters, and repeated mount/dispose scenarios |
| Core contracts grow into generic native facades | Review every new operation for domain semantics and add a fake-backend test before adopting it |
| Full desktop work delays the first visible result | Restrict milestone 1 to the actual Calc dependency slice; keep later shell/vendor work in separate milestones |

The first checkpoint for review is a complete calculator PNG and passing
pointer/keyboard scenarios produced by Bun alone. That is the evidence that
the current dependencies and semantic architecture meet in working code.
