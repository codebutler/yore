# Renderer independence audit

Audited 2026-09-06 at `b5f13660ea176af97d057827889a18869ca19f43` (#971).
This is an audit, not an implementation of the proposed fixes.

## Result

The retained widget kernel is usable without a DOM. The application and shell
stack is not yet replaceable by another renderer. The migration successfully
removed native element access from ordinary widget code, but some browser
dependencies have been moved behind value-shaped APIs rather than inverted.
Passing the current gates does not establish renderer independence.

The most immediate canvas prerequisites are shared widget defaults, explicit
renderer initialization, and target-aware environment services. Window policy,
cross-surface dismissal, and vendor capabilities need additional work before a
canvas desktop. We should not duplicate browser-only widget defaults in Skia.

## Evidence and scope

Inspected production GUI imports, renderer contracts and their imported domain
contracts, app/window mounting, window policy, menus/popovers, shell styles,
keyboard routing, viewport/preferences, font/theme/storage setup, and the PDF
capability's actual application and vendor callers. Reviewed compiler configs,
the typecheck runner, and the import, structural-DOM, retained-boundary, shared-JS,
and window-policy gates. This is a boundary audit, not an exhaustive behavioral
test of all applications or every platform implementation.

Reproduce the isolated observations with:

```sh
bun install --frozen-lockfile
bun scripts/audit-renderer-independence.mjs
bun run typecheck
bun test sdk/gui/widget-kernel.test.ts sdk/gui/internal/widgets/button.test.ts sdk/platform/widget-mount.test.ts sdk/platform/keyboard.test.ts sdk/platform/renderer/event-routing.test.ts
```

The probe script reports data; its exit status is not a readiness verdict.
It changes no tracked sources, runs each runtime probe in a separate process,
and simulates a failed compiler executable in a temporary PATH directory.

| Observation | Result |
| --- | --- |
| Full `bun run typecheck` | Passed all existing gates |
| Raw GUI no-DOM compile | Exit 0; no diagnostics |
| Raw app no-DOM compile | Exit 1; 1,752 diagnostics, none in `js/` |
| Raw program no-DOM compile | Exit 1; 1,840 diagnostics, none in `js/` |
| Simulated compiler launch failure | App/program wrappers exit 0 and print success; GUI wrapper exits 127 |
| RecordingRenderer construction/update/disposal | Works with no `document` or `window`; content patch flushes before measurement |
| Button snapshot | Empty layout; paint contains only `recipe: "button"` |
| Import DOM renderer after installing a fake mount provider | Fake provider is replaced; subsequent mount throws `document is not defined` |
| Headless environment | Viewport is 0×0; `fontsReady()` resolves with no font provider |
| Deferred `Input.autofocus()` before mounting | Exit 1: `requestAnimationFrame is not defined` |
| Focused existing tests | 28 passed, 0 failed, 100 expectations |
| Full `bun test` | 2,751 passed, 0 failed, 22,736 expectations across 408 files |
| Lint and formatting | Passed |

The raw compiler counts describe the dependency graph, not 1,840 confirmed
architectural defects: browser adapters legitimately require browser types.

## Findings

### F1 — High: boundary gates can report success without a compiler

**Classification:** confirmed enforcement defect; prerequisite for trustworthy
remediation checks.

`scripts/check-programs-nodom.mjs:8` launches TypeScript, but line 21 filters
diagnostics to `js/` and never checks the child status/error. The app counterpart
does the same at `scripts/check-app-nodom.mjs:76` and `:86`. Both fail open when
the compiler launcher exits 127 with `Script not found "tsc"`. The probe
reproduces this even with all dependencies installed. The overall typecheck
runner still fails on missing tooling through its other compiler invocations;
the defect is in the individual wrappers, not evidence that all CI fails open.

Even on a normal run, these wrappers discard errors in imported platform
implementations. Their success means caller files have no reported errors, not
that their imports are browser-free. `tsconfig.nodom.json` and
`tsconfig.programs-nodom.json` use `webworker`, `allowJs`, `checkJs: false`, and
`skipLibCheck`; Web APIs available to workers are deliberately still permitted.

**Remedy/owner:** tooling should reject process launch failures, signals,
timeouts, unrecognized failures, and compiler configuration failures. Separate
caller-syntax checks from a strict compiler project for neutral code and its
contracts. Do not simply fail every platform diagnostic before splitting the
implementations from those contracts.

**Regression:** missing executable, failed launcher, malformed config, a real
caller violation, and a transitive browser import each produce the documented
failure; a valid neutral graph passes.

### F2 — High: semantic widgets depend on defaults defined only in DOM CSS

**Classification:** missing shared renderer semantics; canvas harness blocker.

`sdk/gui/internal/widgets/button.ts:32` initializes control state and a paint recipe.
Its recorded snapshot has no padding, minimum width, font metrics, border, or
interaction refinements. These come from
`sdk/platform/renderer/dom-renderer.ts:240`, including the 72px minimum width,
padding, font size, hover, press, disabled, and focus styling. Toolbar, inputs,
listboxes, and other recipes have the same arrangement nearby. Root inheritance
also comes from `sdk/platform/renderer/base-styles.ts:51`.

A recipe identifier is a valid semantic abstraction. The gap is that its
definition is only executable as CSS: a Skia renderer must reconstruct it or
silently render different widgets. DOM-specific CSS lowering itself is valid.

**Remedy/owner:** make toolkit defaults and refinement precedence shared typed
data, resolved before backend lowering. Preserve current override and inheritance
behavior. Keep native resets and CSS emission inside the DOM backend.

**Regression:** the same Button/Toolbar/Label defaults resolve under a recording
backend and DOM; explicit overrides win; hover/press/selected/focus precedence
and inherited metrics have value-level tests plus DOM reference screenshots.

### F3 — High: renderer selection is hardwired and has import-time effects

**Classification:** confirmed integration coupling; initialization is a harness
prerequisite, application-window integration is a later desktop prerequisite.

`sdk/system/windows/toolkit-app.ts:16` imports stylesheet operations and `dom-renderer.ts`, installs
the browser surface-style provider at line 49, and selects browser persistence
at line 59. `sdk/system/windows/mount.ts:452` imports the DOM renderer, frame renderer, and
native app styles; line 529 constructs `DomWidgetRenderer`, mounts into
`desktopRoot()` or a native modal host, then calls the DOM-only
`applicationWindow()` method. This cannot be replaced using `WidgetRenderer`
alone.

`sdk/platform/renderer/dom-renderer.ts:4355` unconditionally installs a global
mount callback on import. `Surface`, `Popover`, and `Listbox` call that singleton
through `sdk/platform/widget-mount.ts:21`. The runtime probe confirms that an
existing provider is overwritten. Import order can therefore decide which
backend receives a later independent surface.

**Remedy/owner:** browser bootstrap should explicitly install browser services;
importing a renderer should not select it. Mount roots through an explicitly
owned rendering environment. For the later desktop, introduce a semantic window
mount service returning policy operations instead of extracting a native frame
from a concrete renderer. The existing durable key/value interface is usable;
move its browser selection out of the generic app bridge.

**Regression:** importing either backend leaves the selected provider unchanged;
the harness mounts DOM and recording/canvas roots deliberately; surface teardown
disposes the correct renderer. Later, window open/close/reopen tests run against
a non-DOM window service.

### F4 — High: environment services and deferred mounting still assume browser globals

**Classification:** confirmed environment coupling; target geometry is a harness
prerequisite, shell media-query migration can follow later.

`sdk/gui/internal/widgets/popover.ts:3` imports `viewport()` for placement. That function
reads structurally cast `globalThis.innerWidth/innerHeight` in
`sdk/platform/viewport.ts:40`; resize listeners are installed at module load
at line 27. A canvas mounted in part of a browser page receives the page's
viewport, not its own bounds; headless code receives 0×0.

`sdk/platform/preferences.ts:9` defines a structural `MediaQueryListLike` and
calls a cast `globalThis.matchMedia`. It also accepts arbitrary CSS media-query
strings. Concrete callers include `shell/taskbar/quick-launch.ts:197` and
`shell/taskbar/start-menu.ts:462`. `sdk/gui/color-scheme.ts:14` initializes its
cached signal from that browser source.

There is also a direct GUI runtime assumption: deferred autofocus/select-all
polls `requestAnimationFrame` in `sdk/gui/internal/widgets/text-control.ts:235` until the
widget mounts. Constructing `new Input().autofocus()` and yielding before mounting
fails headlessly with a ReferenceError. The GUI compile accepts the worker-global
animation-frame type, so the otherwise successful no-DOM compile misses this.
Synchronous mounting before the queued callback does not hit this failure.

**Remedy/owner:** inject viewport dimensions/change events and named preference
values into the rendering environment. The browser host may legitimately use
matchMedia; GUI and shell policy should consume dimensions and preferences.
Make coordinate space explicit for placement, measurement, and pointer samples.
Replace deferred text-control mount polling with an owned mount/readiness hook;
keep actual frame scheduling in the renderer/host.

**Regression:** two targets with different dimensions place popovers correctly
without modifying globals; provider-driven resize and preference changes update
layout/paint and clean up subscriptions.
Deferred autofocus must survive an asynchronous mount and cancel on disposal
without requiring a browser-global animation-frame function.

### F5 — High: outside-press policy receives DOM ID ancestry

**Classification:** confirmed protocol leak; prerequisite for canvas menus and
shell surfaces, not the initial button/grid harness.

`sdk/platform/renderer/types.ts:1516` describes `targetIds` as element IDs from
the press target. The DOM renderer constructs them from `composedPath()` in
`sdk/platform/renderer/dom-renderer.ts:3729`. GUI policy then recognizes
`yore-context-menu-` prefixes in `sdk/gui/menu.ts:665`. Shell consumers recognize
IDs in `shell/taskbar/start-menu.ts:436`, `shell/taskbar/task-buttons.ts:580`, and
`shell/taskbar/volume.ts:130`.

These strings avoid transporting nodes but still make policy depend on native
representation and naming. A second renderer would have to imitate DOM IDs and
ancestry to preserve dismissal behavior.

**Remedy/owner:** express dismissal exclusions using widget/surface identities
and ownership relationships; resolve hits to those identities inside each
renderer. Keep native element IDs private.

**Regression:** nested menus, task switcher, volume trigger, and unrelated
outside presses dismiss correctly from semantic hits with no DOM ID strings.

### F6 — Medium: window policy still depends on a concrete DOM handle and CSS values

**Classification:** confirmed policy coupling; canvas desktop prerequisite.

`sdk/platform/window.ts:291` exposes a concrete class with a private
HTMLElement-backed constructor. `windowHandle(unknown)` casts objects to
HTMLElement at line 1086; this is not a renderer-independent window identity.
`sdk/system/windows/internal/semantic-window.ts:6` imports the class at runtime and its
resolver uses `instanceof WindowHandle` at line 27.

`sdk/platform/renderer/window-frame-contract.ts:18` permits raw strings in frame
geometry, and line 94 exposes `classNames`. Those classes are passed from
`sdk/system/windows/mount.ts:538`; callers include `sdk/system/dialog.ts:276` and
`shell/run-dialog.ts:498`. Maximize/restore stores CSS strings via
`sdk/system/windows.ts:305`, `:350`, `:359` and
`sdk/system/windows/internal/window-state.ts:7`.

**Remedy/owner:** window policy should hold stable semantic identities and a
backend-independent frame service. Use typed authored geometry preserving
unset/auto/relative values, and explicit appearance/role options rather than
class names. Native handles and their interning remain private to DOM realization.

**Regression:** non-DOM window identity survives reopen/lookup, maximize/restore
round-trips authored geometry, and dialog roles preserve appearance without
transporting CSS classes. Retain existing cluster/focus/close policy tests.

### F7 — Medium: theme and font readiness have no common renderer environment

**Classification:** missing service contracts; needed for meaningful canvas parity.

`sdk/system/appearance/internal/accent-prefs.ts:74` calls `applyShellAccent`, whose implementation only sets a
document attribute (`sdk/platform/theme.ts:4`). Theme tokens are typed, but
`sdk/platform/renderer/dom-renderer.ts:828` resolves even canvas colors by reading
computed CSS and, for mixtures, a temporary span. `sdk/platform/fonts.ts:3`
waits for `document.fonts` and resolves immediately headlessly; it says nothing
about CanvasKit typefaces. AMP consumes it at `apps/amp/amp-window.ts:138`.
Window reveal also checks browser font state at `sdk/system/windows/mount.ts:786`.

**Remedy/owner:** shared theme values/change events and font asset identities
should feed both renderers. Each renderer owns font loading, text measurement,
and readiness for its target. Browser computed styles can remain an adapter
detail, but cannot be the only source of theme values for Skia.

**Regression:** identical theme tokens resolve numerically in both backends;
theme changes repaint; delayed font loading invalidates text measurement and
readiness waits for the actual backend font registry.

### F8 — Medium: the PDF capability exposes vendor rendering objects through unknown

**Classification:** confirmed vendor/implementation-shaped contract; deferred
capability work, not a canvas harness prerequisite.

`sdk/gui/internal/widgets/pdf-pages.ts:18` returns `PdfViewerSurface`. Its contract exposes
canvas render steps, text-layer container creation, observers, and `page: unknown`
and `textContent: unknown` (`sdk/platform/renderer/pdf-viewer-contract.ts:17`).
Viewer retrieves a pdf.js page and passes it through at
`apps/viewer/render-engine.ts:324` and `:339`; the adapter casts it back to
`PdfPageForRender` and calls `.render({canvasContext, ...})` at
`sdk/platform/vendors/pdfjs.ts:272`.

This is a real vendor object handoff, not just an imprecise scalar type. It hides
native types while prescribing DOM/canvas realization steps to application code.

**Remedy/owner:** keep pdf.js document/page objects and scheduling of native page
surfaces in the capability implementation. Expose owned typed document/page
identities, page dimensions, render/cancel requests, search, selection, and
navigation results. Preserve application document/navigation policy.

**Regression:** a fake PDF capability supports Viewer navigation and cancellation
without pdf.js objects or text-layer containers; replacement/disposal cancels
in-flight work. Render unsupported PDF explicitly in the first canvas milestone.

### F9 — Medium: native control behavior lacks backend conformance coverage

**Classification:** missing behavioral specification/verification, not an illicit
use of native controls inside the DOM renderer.

The renderer creates real buttons, inputs, checkboxes, and radios at
`sdk/platform/renderer/dom-renderer.ts:584`, then forwards native input/change
and submit events (`:3756`, `:3956`). Focusability also partly comes from native
element defaults (`:2302`). The kernel receives semantic events; the browser
supplies activation, focus traversal, and control default actions.

Current Button tests (`sdk/gui/internal/widgets/button.test.ts:45`) inject a semantic press
directly. That proves widget handling, not how another renderer turns keyboard
and pointer input into exactly one activation. This audit did not establish
complete event parity across the whole widget catalog.

**Remedy/owner:** document backend obligations and add shared conformance scenarios
for the supported controls, including disabled suppression, focus order,
Enter/Space activation, propagation/consumption, and pointer capture cancellation.
Implement these inside the canvas input adapter or reusable neutral control logic.

**Regression:** drive the same input scenarios against DOM and canvas; no duplicate
clicks, focus on disposed controls, or activation of disabled buttons. Extend to
forms and editing only when those capabilities enter scope.

## Gate coverage, legitimate boundaries, and stale documentation

- `scripts/check-retained-boundary.mjs:199` scans forbidden keys only in
  `renderer/types.ts`, not its imported domain contracts. `classNames` is also
  absent from the key set. The passing gate therefore does not cover F6/F8.
- `scripts/check-app-platform-dom.mjs:16` bans four direct import targets only;
  it does not prove that other platform APIs are abstract. Its resolver checks
  relative imports, while `check-platform-imports.mjs` handles root-relative
  imports as well. No live bypass through this gap was established here.
- `scripts/check-app-structural-dom.mjs:49` scans app sources, not neutral platform
  contracts/implementations such as preferences/viewport. The shared-JS checker
  tests a small set of native identifiers; the window-policy checker explicitly
  lists only three files. These checks are useful ratchets, not an architecture
  proof. Expand enforcement over an explicitly classified neutral module graph.
- The GUI compiler genuinely passes without lib.dom, and the recording probe
  confirms construction, retained state, patch ordering, and disposal work.
  `WidgetRenderer` is a useful existing seam; a second Solid runtime is unnecessary.
- Browser DOM code belongs in the DOM renderer and browser hosts. Audio, storage,
  networking, worker APIs, and browser implementations are not automatically
  violations because they use Web APIs. The architectural question is whether
  callers can select a different implementation through an appropriate contract.
- `PersistentValueStore` and the value-based keyboard broker already offer useful
  injection seams. `sdk/system/keyboard.ts:37` still selects browser-global input through
  `sdk/platform/input.ts:122`; a canvas host must provide focused-widget context
  because DOM composed paths cannot identify controls drawn inside a canvas.
- HTML content in a web view or rich-text document is a legitimate domain format.
  For example, Surf's `SCROLLBAR_CSS` import (`apps/surf/store.ts:17`, `:526`)
  is embedded in displayed HTML; this alone is not a toolkit escape hatch.
- General widget length strings are parsed into a closed typed vocabulary by
  `sdk/gui/internal/widgets/widget.ts:187`. Do not conflate that convenience syntax with
  the raw frame-style strings in F6. Generic key casts in List/VirtualList are
  likewise not evidence of hidden native handles.
- `CLAUDE.md` still describes old `.js` modules, shadow-root queries, and custom
  element mounting. `.claude/rules/gui-apps.md` claims zero CSS and says the driver
  config is deleted while older sections discuss legacy APIs. Source comments in
  window/style helpers retain superseded migration-stage descriptions. Update
  these after establishing the actual boundaries; do not treat them as evidence
  that the implementation is independent.

## Ordered remediation and revised canvas entry criteria

1. **Make enforcement truthful (F1).** Harden compiler failure handling; define
   the neutral module/contract graph and distinguish its checks from browser
   adapter checks. Add transitive contract/import coverage for F4–F8 without
   weakening existing app restrictions.
2. **Make the harness self-contained (F2–F4, F7, F9).** Extract shared typed
   defaults and state precedence; remove renderer-selection import side effects;
   provide explicit target geometry, theme/font readiness, and input semantics.
   Prove Box/Row/Column/Grid/Label/Button/Icon/Image with a recording backend and
   reference DOM captures. Do not require migrating the desktop to do this.
3. **Port the agreed Yoga/Skia foundation.** Recover the historical layout,
   painting, and asset code against these contracts. Add stable identity,
   cleanup, layout/hit-test, repaint, resize/DPR, and interaction coverage in a
   dedicated browser harness. Keep desktop boot unchanged and show unsupported
   capabilities explicitly. Do not resurrect CSS parsing or duplicate recipes
   merely to accommodate the historical scaffold.
4. **Prepare a canvas desktop later (F3–F6).** Invert app/window mounting and
   policy handles, remove DOM-ID dismissal policy, and route shell/global input
   through semantic hit/focus state. Test dialogs, menus, focus, window clusters,
   maximize/restore, and disposal against both backends.
5. **Migrate deferred capabilities separately (F8 and beyond).** PDF is a concrete
   example; editing, media, web/engine surfaces, IME, and accessibility need their
   own capability-specific audits and parity criteria before claiming support.

No architecture fixes or Yoga/Skia code are included in this audit. Native-shell
support and full desktop parity remain outside the first canvas milestone.
No browser screenshot was needed to establish these source/contract findings;
current visual parity and native input behavior were not re-verified here.
Live remote inspection previously failed due to GitHub DNS; historical salvage
locations were inspected from local remote-tracking refs. This does not affect
the audited local HEAD or the reproducible probes.
