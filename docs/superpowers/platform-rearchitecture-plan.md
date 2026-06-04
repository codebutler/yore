# Platform re-architecture plan — fix all 8 concept-level findings

Durable plan for the `js/platform/` re-architecting. Driven by the concept-level
audit of `js/platform/dom/`. Scope: fix ALL findings (F1–F8) + complete the
input/overlay contract migration. NO backward compatibility — every change picks
the one correct shape and migrates EVERY consumer in the same change; old paths are
deleted, never wrapped.

## The core problem

The reorg moved files as if "host-realm + DOM-touching" were one category. Three
distinct AGNOSTIC concepts got swept into `js/platform/dom/` with the genuine DOM
backend: (1) the reconciler/mount/style/projection ENGINE, (2) the menu/dialog/
window-animation INTERACTION MODELS, (3) the inert SCENE VOCABULARY (pure widget
builders). Consequence: the north-star acceptance test — "swap the renderer at one
injection point → pixel-identical, zero chrome changes" — is FALSE today, because
`realize()` (the hard reconciler logic) is hardcoded to `document.*` while the
universal-renderer `NodeOps` seam (`renderer-instance.ts`) that exists for the swap
is unused by `realize()`. This plan makes that test true.

## Target ownership (the boundary the plan enforces)

- **`js/ui`** — SCENE VOCABULARY + INERT BUILDERS + canonical cross-membrane data
  shapes (`ElementSpec`, `StyleObject`, `MenuEntry`, `DialogConfig`, `SynthEvent`,
  `DrawSurface`, `DragPayload`, `BoxController`, `Geometry`). No DOM, no Solid-IO,
  no `platform/*` import. The compartment's `pc-ui` resolves here and must NOT
  transitively reach `platform/dom`.
- **`js/platform/contract`** — ABSTRACT, parameterized, backend-agnostic PORTS:
  `Renderer<N,S,F>`, `NodeOps<N>`, `StyleScope`, the projection contract,
  `WindowingHost`, `DialogHost`/`MenuHost`, `VisualHost`, `InputHost`,
  `OverlayHost`, `DragBridge` + ALL their payload types. Depends on nothing below.
- **`js/platform/dom`** — DOM BACKEND ONLY: `NodeOps<Node>`, `applyElementSpec`
  (leaf), the emotion `StyleScope` impl, the projection PROJECTORS, the surface
  ADAPTERS for windowing/dialog/menu/visual, `window-dom` el-ops, `wireWindow`.
  Zero reconciler logic, zero interaction models, zero inert builders, zero
  abstract types.
- **`js/shared`** — pure realm-agnostic math: placement/virtualization/geometry/
  safe-zone, the keyboard-nav routing core.
- **`js/runtime`** — agnostic host logic: capability facades (delegate via
  `activePlatform()`), WM DECISION logic, agnostic policies (error-boundary/reload,
  interaction models, window-animation model), SES loaders. No raw DOM types;
  reaches DOM only through `activePlatform()`.

## Findings → phases (executed in dependency order)

Each phase: build forward (delete old), GATE (committed-subset `tsc` + `bun test` +
`lint:dom`/`lint:conventions`/`oxlint`), boot-verify (poll `__pcBoot`, never a fixed
sleep; for reactive surfaces launch ≥2 instances + main-thread ping), and where the
SES boundary is touched, re-run the escape-e2e and require BLOCKED. Commit is
SCRIPT-gated on the subset build (`if subset-tsc==0`). One commit per phase.

### P1 — F3: contract owns its payload types  [LOW risk, do first]  ✅ DONE 8854f333
Move `Geometry` (from `dom/windowing/window-dom.ts`), `DialogConfig`/`DialogButton`/
`DialogButtonVariant` (from `dom/dialog/dialog-host.tsx`), `OpenMenuOpts` (from
`dom/dialog/menu-host.tsx`), `DragBridge` (from `dom/windowing/windows.ts`) DOWN into
`platform/contract/`. The DOM impls import them from the contract. Arrow points one
way (`dom → contract`), never back. Pure type relocation.

### P2 — F2-cat1 + the math: evacuate the inert/agnostic units  [LOW-MED]  ✅ DONE 3171972b (builders) + 4953a4ba (math)
- Inert builders → `js/ui/widgets/`: `code-editor`, `rich-text-editor`, `video`,
  `webview`. Update `js/ui/index.ts` to export them locally (not from `platform/dom`).
- Pure math → `js/shared/`: `popover-placement`(+test) + `menu-triangle`(+test) →
  `js/shared/geometry/`; `list-window`(+test) → `js/shared/virtualization/`.
- `active-emotion.ts` → `js/shared/` (renderer-shared css-context holder) — but see
  P5b: F4 replaces the ambient global, so this may instead be deleted there.
Update every importer; delete the old paths.

### P3 — input + overlay behind the contract  [MED, SES-critical]  ✅ DONE 38b74621 (overlay) + 0f442718 (input)
The previously-deferred migration. Extract the ENGINES of `capabilities/{pointer,
keyboard,viewport,overlay}.ts` → `platform/dom/{input,surfaces}/` (move projections
VERBATIM — do not rewrite the membrane). Define `InputHost` (pointer/keyboard/
viewport) + `OverlayHost` in the contract; bind in `domPlatform`; the facades
delegate via `activePlatform()`. Re-run escape-e2e → require BLOCKED (pointer +
keyboard project host events; this is the escape-risk surface).

### P4 — F7: first-class projection layer  [LOW-MED, SES-critical]  ✅ DONE d1693135
Promote `SynthEvent` into `js/ui/types.ts` (canonical projected-event shape). Define
a `Projection` contract (drawSurface/event/dragPayload/controller). Move the
projectors out of `primitives-impl.ts` into `platform/dom/projection/`; expose via
`activePlatform().projection`. `capabilities/{canvas,visual,overlay}` stop
deep-importing `platform/dom` internals — they go through `activePlatform()`.
Escape-e2e → BLOCKED.

### P5 — F1 + F4 + F8: the engine redraw  [HIGH risk, test-first — the deep one]  ✅ DONE
The load-bearing refactor; done as two gated commits, test-first.
**F4 ✅ 4a8b9382** (active-emotion ambient global deleted; CssScope threaded
explicitly through realize). **F1+F8 ✅ 30bcafe8** (agnostic Reconciler<N> over
NodeOps<N> in reconciler.ts; renderer.ts = domNodeOps + construction; the
stub-NodeOps swap-test in reconciler.test.ts is structurally real). The
mountWidget MountSurface split (the ErrorBoundary mount-policy) was left
DOM-bound — highest entanglement, lowest marginal value; revisit only if a second
backend lands.
- **F8**: parameterize `Renderer<N,S,F>`; `NodeOps<N>` interface; split `mountWidget`
  into agnostic mount-policy (error-boundary/reload/root lifecycle) over a
  `MountSurface` port.
- **F1**: lift `realize`/`appendChildren`/`toInsertable`/`toKeyedInsertable`/`keyOf`/
  the DENIED_TAGS validation/the reactive-slot wiring + per-item `createRoot`
  lifetimes into an agnostic `Reconciler<N>` parameterized over `NodeOps<N>` +
  `StyleScope` + projection. DOM backend = `NodeOps<Node>` + `applyElementSpec`.
  The unused `createRenderer` instance becomes the DOM `NodeOps`.
- **F4**: `StyleScope` interface (`resolve(style) → RenderStyleHandle`, opaque);
  thread it as a reconciler PARAMETER, deleting the `active-emotion.ts` ambient
  global + `withActiveCss`/`getActiveCss` and the "activeCss outside scope" bug
  class. DOM `StyleScope` wraps emotion (per-window shadow + head instances).
- VERIFY: the existing renderer/`*.test.ts` pass; live keyed-list (Filer
  drag-reorder, taskbar enter/leave) with ≥2 instances + main-thread ping; the
  swap-test becomes structurally real (a stub `NodeOps` could render the scene).
  escape-e2e → BLOCKED.

### P6 — F5: extract the interaction models  [MED-HIGH]  ✅ DONE (menu)
**MenuController ✅** (`js/runtime/chrome-host/menu-controller.ts` + `.test.ts`):
the AGNOSTIC menu policy — flyout depth-stack, open/close cascade ordering,
select→close→fire, depth-aware `closeSelf` (Esc/ArrowLeft), `notifyClosed`
(out-of-band registry-close sync) — over a `MenuSurface` port (opaque
`MenuPanelHandle`/`MenuRowHandle` + `MenuRowHooks`). No DOM, unit-tested with a
stub surface (7 tests). The DOM round-trip is KILLED: the surface captures each
row element at realize-time via the `_mount` hook and wires it to its ORIGINAL
`MenuItem` datum — never `querySelectorAll` to rebuild the model. DOM
`MenuSurface` (`js/platform/dom/dialog/menu-surface.tsx`) owns rendering +
placement + safe-zone + row/keyboard wiring + popup-registry; `menu-host.tsx`
shrinks to `openMenuAt` = createDomMenuSurface + openMenu(controller). Verified:
`scripts/visual/menu-e2e.mjs` 23/23 live (real mouse+keyboard: leaf-click, Esc,
click-outside, pointerdown/hover/keyboard flyout-open, 3-deep nesting, sibling
cascade, depth-aware Esc cascade, disabled inert); escape-e2e BLOCKED;
adversarial review clean (zero behavioral regressions vs the original).
**DialogController DEFERRED** (lower value — the dialog host is already a thin
modal-Window wrapper with no flyout-stack / safe-zone / keyboard-cursor state
machine to extract; revisit if a second backend lands or the dialog host grows
agnostic policy worth porting).

### P7 — F6 + F2-cat3: windowing + stateful widgets  [MED]  ✅ DONE
**F6 ✅ 408c0e2f** (WindowEntry holds no DOM; el→WindowingHost.hostEl; attention
field-sync). **Window-animation FLIP model ✅ 0b589442** (→ js/shared). **Window
chrome-builder split ✅ 37bfcab0** (resolveWindowChrome/frameStyle/renderTitlebar/
etc → js/ui/widgets/window-chrome; window.tsx 1363→~530, only Window()+wireWindow
stay). **F2-cat3 ✅**: FolderView (0a961d9b) + PathBar (e78304b4) → inert js/ui
widgets (hosts own VFS+selection+glyph; pc-os/vfs re-exports glyphForEntry);
Table → js/ui (f0114042/6ceddb2f). ListView is NOT inertified — it has zero VFS
I/O; its scroll-listener + ResizeObserver virtualization is legitimate DOM-realm
(needs the real scroll container), so it correctly STAYS in platform/dom (the
#62 "baked VFS I/O" premise didn't apply to it). Also thinned: the agnostic
reconciler → js/shared/render (a8baa697).
- Drop `el: HTMLElement` + `keyHandler: (KeyboardEvent)` from `WindowEntry` (the
  agnostic WM's central struct must hold `instanceKey` only; el lives solely in the
  `WindowingHost` registry; keyboard bridging is projected).
- Window widget's chrome-builder half (`resolveWindowChrome`/`renderTitlebar`/
  `frameStyle`/`chromeGlyph`) → `js/ui/widgets/window-chrome`; only `wireWindow`
  stays in `platform/dom` as the `_mount` handler behind a typed `WindowWiring` port.
- Window-animation MODEL (rects → transform spec) + thin DOM applier in `window-dom`.
- F2-cat3 (= task #62): `FolderView`/`PathBar`/`Table`/`ListView` split into inert
  presentational builders in `js/ui/widgets/` (props: `entries`/`selected`/`onOpen`)
  + the VFS/selection binding done by the APP (Filer), not baked into the widget.
  The inert builders import no `solid`-IO and no `/legacy/vfs`.

## Done criteria
1. Every finding F1–F8 resolved; the "boundary should be" ownership holds (verified
   by grep: `js/ui` imports no `platform/*`; `contract/` imports no `dom/`;
   `platform/dom/` contains no inert builder / interaction model / abstract type;
   `WindowEntry` holds no DOM type; no capability deep-imports `platform/dom`).
2. The renderer is backend-parameterized: a stub `NodeOps`/`StyleScope` can drive
   the scene (the swap-test is structurally true — proven by a smoke test that
   realizes a spec tree through a non-DOM `NodeOps` recording calls).
3. Everything host-side reaches platform services ONLY via `activePlatform()` (incl.
   input/overlay/projection); no direct `platform/dom` impl import outside
   `platform/dom/index.ts` and the contract.
4. `bunx tsc` 0; `bun test` at/above baseline; `lint:dom`/`lint:conventions`/`oxlint`
   clean; escape-e2e BLOCKED; live boot + taskbar + windows + dialog/menu + keyed
   lists all operate through the active platform with no errors.

## Cross-cutting rules
- NO backward compat: delete the old path + migrate all consumers in the same commit.
- Gate every commit on the committed-subset build (stash-keep-index + tsc); never
  commit on a failing subset.
- Boot-verify poll-based (never fixed sleep); reactive surfaces ≥2 instances + ping;
  kill orphan `headl[e]ss_shell` before timing probes.
- SES-touching phases (P3/P4/P5) re-run escape-e2e → BLOCKED is a commit gate.
- The F1 engine redraw is test-first; it is the keyed-cache/reactive-slot code that
  has regressed before — adversarial-review it before commit.
