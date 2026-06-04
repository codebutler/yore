# How to add a new renderer or platform (pc-ui v2)

This document explains the boundaries you must cross to (a) swap the rendering
backend (e.g. a canvas or remote renderer) and (b) port the desktop to a new host
platform. The deliberate design here, per the owner's decision, is **NOT** to make
everything declarative: imperative host-mechanics are kept, but they live behind
clearly-labeled capability seams, and only ONE category of code creates the scene.

## The mental model: two categories of browser coupling

There are exactly two kinds of browser/DOM coupling in `js/runtime/**`, and they
are kept separate on purpose:

1. **Declarative RENDERING — the scene seam.** An app or chrome compartment builds
   an inert `ElementSpec` tree and returns it; the host materializes it into real
   DOM in `js/runtime/renderer/`. This is the part a *renderer backend* replaces. A
   swap here means "draw the same scene with a different node toolkit" (DOM today;
   canvas/native tomorrow).
2. **Imperative PLATFORM MECHANICS — the capability seams.** Window
   drag/resize/geometry, modal scrims, sheet glue, pointer/marquee gestures,
   toasts, viewport reads, keyboard capture, full-window visuals. These cannot be
   expressed as a returned spec because they need `document`-level listeners,
   `getBoundingClientRect` hit-testing, `composedPath()` shadow-piercing, and
   CSS-transform animation. They live host-side and expose only **projected, inert
   facades** (`js/runtime/capabilities/*`, the `pc-os/*` module map). This is the
   part a *platform port* reimplements.

Both exist because the SES sandbox forbids the compartment from touching the DOM at
all (see "The SES boundary" below). Declarative rendering is enough for the scene;
everything stateful/imperative about the *host environment* has to run in the one
DOM-exempt realm and be handed to compartments as numbers, strings, structs, and
callbacks — never host objects.

## Where host-mechanics live (and the consolidation status)

The intended **single labeled home for imperative host-mechanics is
`js/runtime/chrome-host/`** (the window manager, dialog/sheet glue, visual
lifecycle live here). `js/runtime/renderer/` is meant to be spec→DOM ONLY;
`js/runtime/boot/` is meant to be pure loaders/bridge; `js/runtime/capabilities/`
holds the `pc-os/*` facades compartments import.

That separation is mostly-but-not-fully realized today. What has been consolidated
into `chrome-host/`: the window manager (`window-manager/`), the dialog host
(`dialog-host.tsx`), the sheet glue (`sheet-host.ts`), and the full-window visual
lifecycle (`visual-manager.ts`). Known mechanics that still live elsewhere and are
DEFERRED to a later consolidation pass (each labeled in its own header):

- `renderer/menu-host.tsx` + `renderer/menu-keyboard-nav.ts` — menu/flyout
  mechanics hosted in `renderer/` (move blocked on the coupled `popup-registry`).
- `boot/popup-registry.ts` — global popup coordination (loader-dir resident).
- The wiring half of `renderer/widgets/window.tsx` (`wireWindow` and below) — a
  spec builder that also carries its post-realize DOM wiring; an extraction is
  planned.
- `renderer/widgets/{folder-view,list-view,table}.tsx` — host-realm widgets that
  own VFS/scroll/sort state; these are slated to become inert `js/ui` widgets
  (separate task) and are re-exported by absolute path through `js/ui/index.ts`, so
  they are NOT moved here.
- `capabilities/{pointer,overlay,viewport,keyboard,visual,windows}.ts` are
  mechanics ENGINES, not thin facades; the rest of `capabilities/*` are thin
  facades. Each header is tagged so a reader can tell which is which.

## The inert-ElementSpec scene contract

The unit of currency between compartments and the host is the `ElementSpec`
(`js/ui/types.ts`). It is plain data tagged `_pcui: "el"` (the discriminant is
probed at `js/runtime/renderer/renderer.ts`). Its fields:

- `tag` — string tag name (treated as untrusted; see denylist below).
- `key` — a **stable machine id** for keyed list reconciliation.
- `style` — a `StyleObject` (emotion `style:{}`), may contain `() => value` thunks
  resolved at render time.
- `class` — string class.
- `attrs` — **inert** DOM attributes only (the only selector-hook surface;
  `data-*`/`aria-*` forwarded by `dataAriaAttrs`, `js/ui/primitives/spec.ts`).
- `host` — a **separate typed channel** for host callbacks
  (`draw`/`onPick`/`options`/`tooltip`). Deliberately split from `attrs` so an inert
  attribute bag can never smuggle an executable callback.
- `on` — projected event handlers.
- `controllerRef` — receives an inert `BoxController` (`js/ui/types.ts`).
- `children` — nested specs / strings / **function children** (reactive slots).

The scene is built by the **compartment-facing scene builder**, which is the custom
inert-spec JSX runtime (`js/ui/jsx-runtime.ts`) plus `buildSpec()`
(`js/ui/primitives/spec.ts`). This is deliberately NOT Solid's JSX runtime: Solid's
resolves function children at build time, which would destroy the reactive bindings
the renderer relies on. Apps and chrome import these as the `pc-ui` / jsx-runtime
module-map entries — never the host renderer.

**The sandbox invariant: primitives return DATA, never NODES.** A returned host
node would carry `.ownerDocument.defaultView` = the host window — a full realm
escape (documented at `js/ui/primitives/spec.ts`). Every imperative affordance a
compartment needs (focus, measure, draw) is therefore mediated by an inert
projection, never a node reference.

## The SES boundary

Apps (`js/apps/<id>/`) and privileged chrome (`js/chrome/`) are evaluated inside a
SES `Compartment` (`js/runtime/boot/compartment-loader.ts`). The compartment
globals are ONLY `{ console, Intl, Temporal, ...extraGlobals }` — there is **no
`document`, `window`, `fetch`, or `indexedDB`** in the compartment. Source is
fetched `?raw=1`, transpiled to CommonJS host-side (`js/runtime/boot/transpile.ts`),
and `compartment.evaluate`d. A compartment's `require(spec)` resolves ONLY (a) its
own relative modules confined to `/js/apps/<id>/` or `/js/chrome/` (a
`../../runtime/...` escape throws) and (b) the supplied module map
(`js/runtime/boot/module-map.ts` base map; the elevated chrome caps merged by
`buildChromeModuleMap`).

What crosses the membrane:
- **OUT (compartment → host):** only the inert `ElementSpec` data an app's component
  returns. `realize()` treats every field as untrusted (tag denylist; the
  unforgeable mount hook).
- **IN (host → compartment):** the host-instantiated module namespaces — `pc-ui`,
  the jsx-runtime, the ONE shared `solid` instance (so all reactivity is created
  host-side), `temporal`, and the `pc-os/*` capability facades. Chrome additionally
  gets the elevated caps (`pc-os/apps`, `pc-os/session`, `pc-os/pointer`,
  `pc-os/visual`, `pc-os/overlay`, `pc-os/viewport`, `pc-os/tray`).

Every `pc-os/*` facade obeys an inert-data contract — scalars/strings/structs/void
in and out, never an `Event`/`Node`/`Element` in an exported signature:
- Events are projected to a `SynthEvent` (`projectEvent`,
  `js/runtime/renderer/primitives-impl.ts`) — scalar fields plus
  `preventDefault`/`stopPropagation`, no `target`/`view`.
- Canvas is projected via `makeDrawSurface` (`js/runtime/renderer/primitives-impl.ts`)
  — the 2D op-set with **no `.canvas`**, so a draw callback can't walk to
  `ctx.canvas.ownerDocument`.
- The imperative `BoxController` (`makeController`,
  `js/runtime/renderer/primitives-impl.ts`) returns only `DOMRect` structs or void —
  never the element.
- The Window widget needs its realized node to wire drag/resize — but it stores the
  wiring in an unforgeable module-private `WeakMap` keyed by the spec object
  (`js/runtime/renderer/host-hooks.ts`), read by `realize` only via
  `getMountHook(spec)`. An app cannot reach the WeakMap nor inject onto a spec.

## The rendering seam: where DOM is created

There is one *named* scene seam but, in practice, an alternative renderer must
replace **three coordinated host-realm pieces** (all inside `js/runtime/renderer/`):

1. **`realize(spec): Node`** — `js/runtime/renderer/renderer.ts`. The recursive
   spec→DOM materializer. Calls `document.createElement` directly, applies the
   `DENIED_TAGS` security denylist (`script`/`iframe`/`form`/etc. render as inert
   `<div>`), resolves style thunks + emotion classes (`resolveStyle`/`classFor`),
   and turns **function children into reactive slots** (`appendChildren`, marker
   text node + Solid `insert`, with the active CSS captured so a later re-render
   resolves against the right window). Keyed list reconciliation lives in
   `toKeyedInsertable`.
2. **`applyElementSpec(el, spec)`** — `js/runtime/renderer/primitives-impl.ts`.
   Called by `realize` after element creation. Per-element imperative application:
   native attrs, projected event wiring, NativeSelect `<option>` building, Canvas
   draw via `makeDrawSurface`, FileInput wiring, `BoxController` hand-off, and the
   mount-hook fire. A new backend needs a parallel implementation of this file.
3. **The Solid universal-renderer ops** — `createRenderer({...})` called once at
   `js/runtime/renderer/renderer-instance.ts` with its DOM node-ops
   (`createElement`, `createTextNode`, `replaceText`, `setProperty`, `insertNode`,
   `removeNode`, `isTextNode`, `getParentNode`, `getFirstChild`, `getNextSibling`).
   This drives the *reactive reconciliation* path (Solid's `insert`/`spread`/
   `render`). The header comment states the intent: "a canvas backend can swap node
   ops later without touching widget code." Note this is a SEPARATE DOM-creation
   path from `realize`'s direct `document.createElement` — a backend must replace
   both.

The mount entry points are also DOM-specific: `mountWidget(appRoot, shadowRoot, css)`
(wraps the tree in Solid's `ErrorBoundary` + per-window `withActiveCss`) and
`mountInBody(spec)` (the body-float seam for menus/dialogs/toasts under the
head-level `globalCss`). The shadow-root + per-window emotion model itself
(`attachShadow`, `js/runtime/renderer/emotion-css.ts`,
`js/runtime/renderer/base-sheets.ts`, `js/runtime/renderer/active-emotion.ts`) is a
DOM-realm styling membrane.

**Honest acceptance-test status:** the north star "swap the renderer at ONE point →
pixel-identical, zero chrome changes" is not satisfiable from a single line today,
but it IS satisfiable from a small, well-isolated set of points all inside
`js/runtime/renderer/`. The scene-building layer above it
(`js/ui/jsx-runtime.ts`, `js/ui/primitives/spec.ts`, the widget spec builders) is
backend-agnostic and untouched by a swap.

## Step-by-step: (a) swapping the renderer impl (e.g. a canvas backend)

1. **Implement the node-ops adapter.** Create a sibling of `renderer-instance.ts`
   that calls `createRenderer({...})` with your backend's ops (your `createElement`
   returns your scene-node type, etc.). This is the reactive-reconciliation half.
2. **Implement `realize()` for your backend.** Materialize an `ElementSpec` into your
   scene node. Keep the `DENIED_TAGS` denylist and the `_pcui === "el"` discriminant
   probe verbatim — they are security gates, not DOM details. Resolve style thunks
   and keep the function-child → reactive-slot mechanism (your equivalent of marker
   + `insert`).
3. **Implement `applyElementSpec()` for your backend.** Reuse the projection helpers
   verbatim — `projectEvent`, `makeDrawSurface`, `makeController`, the drag/file
   projection — because they are the membrane sanitizers, not backend code. Only the
   "write attr / attach listener / get 2D context" leaves change.
4. **Implement the mount seams** `mountWidget` / `mountInBody` for your scene graph,
   including your equivalent of per-window style scoping.
5. **Swap via the SES module map, not the import graph.** The future-canvas plan
   (`jsx-runtime.ts` header) is to have the backend supply its own jsx-runtime +
   renderer through the module map (`js/runtime/boot/module-map.ts`). Widget code and
   apps do not change.
6. **Do not touch** the scene builders (`js/ui/**`), the widget spec builders, or any
   `pc-os/*` facade signature. If you find yourself needing a host object across the
   membrane, you are doing it wrong — re-project to scalars.

## Step-by-step: (b) porting platform mechanics to a new host

Platform mechanics are the imperative engines behind the capability facades. To port
them:

1. **Keep the decision layer; reimplement the leaf ops.** The window-manager
   decision logic is already DOM-free and bun-tested:
   `js/runtime/chrome-host/window-manager/index.ts` (focus stack, z-banding,
   activation, modal registry), `focus-stack.ts` (pure `Z` bands +
   raise/drop/topMost), and `clusters.ts` (prop→attr translation). It routes every
   DOM op through `js/runtime/capabilities/windows.ts` (the key→element map) which
   delegates to `js/runtime/chrome-host/window-manager/window-dom.ts` (every
   `el`-touching op: `style.left/top/zIndex`, `getBoundingClientRect`, scrim
   creation, transitions). **You reimplement `windows.ts` + `window-dom.ts` for your
   host; you keep `index.ts` + `focus-stack.ts` + `clusters.ts`.**
2. **Reimplement the window-widget wiring half.**
   `js/runtime/renderer/widgets/window.tsx` returns an inert spec (portable), but
   `wireWindow()` (drag/resize/collapse/chrome buttons/geometry persistence) is pure
   DOM fired via the mount hook. Port the `wire*` functions; keep the spec builder.
3. **Reimplement the standalone mechanics engines**, each behind its existing facade:
   `js/runtime/capabilities/pointer.ts` (drag/marquee `window`-level listeners +
   rubberband div), `js/runtime/capabilities/overlay.ts` (toast DOM + auto-dismiss),
   `js/runtime/capabilities/viewport.ts` (`innerWidth`/resize reads),
   `js/runtime/capabilities/keyboard.ts` (capture-phase keydown → projected
   `KeyEvent`), `js/runtime/capabilities/visual.ts` +
   `js/runtime/chrome-host/visual-manager.ts` (full-viewport canvas lifecycle, DPR
   sizing, mutual exclusion), and the dialog/sheet glue
   (`js/runtime/chrome-host/dialog-host.tsx`, `js/runtime/chrome-host/sheet-host.ts`).
   Each MUST keep its projected, inert facade signature unchanged so no compartment
   notices the port.
4. **Reimplement the boot mount seams** (`js/runtime/boot/boot.ts`): the host-chrome
   mount path (`withActiveCss(globalCss, () => realize(spec))` then
   `body.appendChild`) and the app mount path (`createElement` → `appendChild` →
   `attachShadow` → `mountWidget`). These are inseparable from the rendering backend
   you chose in (a).
5. **Reuse the projection sanitizers, never re-derive them.** Any new facade whose
   callback receives a host-derived object (Event, 2D context, Node) MUST project to
   a frozen, host-ref-free value using the existing `projectEvent` / `makeDrawSurface`
   / `BoxController` patterns. Re-deriving the boundary is how SES escapes ship. A
   `pc-os/**` export may not name a DOM-lib type.

## What you reimplement vs what is realm-agnostic

| Concern | File(s) | On renderer swap | On platform port |
| --- | --- | --- | --- |
| Inert scene contract (`ElementSpec`) | `js/ui/types.ts` | Keep | Keep |
| Scene builder (jsx-runtime, `buildSpec`) | `js/ui/jsx-runtime.ts`, `js/ui/primitives/spec.ts` | Keep | Keep |
| Widget spec builders (Button/Box/Window-spec/PathBar/CodeEditor/…) | `js/ui/widgets/**`, `js/runtime/renderer/widgets/*.tsx` (spec half) | Keep | Keep |
| Solid node-ops adapter | `js/runtime/renderer/renderer-instance.ts` | **Reimplement** | Keep (unless host changes) |
| Spec materializer `realize()` | `js/runtime/renderer/renderer.ts` | **Reimplement** | Keep |
| Per-element apply `applyElementSpec()` | `js/runtime/renderer/primitives-impl.ts` | **Reimplement** (reuse projection helpers) | Keep |
| Membrane projections (`projectEvent`, `makeDrawSurface`, `makeController`, drag/file) | `js/runtime/renderer/primitives-impl.ts` | Keep (reuse) | Keep (reuse) |
| Mount seams (`mountWidget`/`mountInBody`) + emotion/shadow scoping | `renderer.ts`, `emotion-css.ts`, `active-emotion.ts`, `base-sheets.ts` | **Reimplement** | **Reimplement** |
| WM decision logic (focus/z-band/modality/clusters) | `chrome-host/window-manager/index.ts`, `focus-stack.ts`, `clusters.ts` | Keep | Keep |
| WM leaf DOM ops + key→element map | `chrome-host/window-manager/window-dom.ts`, `capabilities/windows.ts` | Keep | **Reimplement** |
| Window-widget wiring (`wireWindow` + drag/resize/collapse) | `renderer/widgets/window.tsx` (wiring half) | Keep | **Reimplement** |
| Modal scrim / sheet glue | `window-dom.ts` (scrim), `chrome-host/sheet-host.ts`, `chrome-host/dialog-host.tsx` | Keep | **Reimplement** |
| Pointer/marquee, toast, viewport, keyboard, visual | `capabilities/{pointer,overlay,viewport,keyboard,visual}.ts`, `chrome-host/visual-manager.ts` | Keep | **Reimplement** (keep facade signatures) |
| Popup coordination (cascade/Esc/click-outside) | `boot/popup-registry.ts` (pure ops), `renderer/menu-host.tsx` (wiring) | pure ops Keep; menu-host wiring **Reimplement** | pure ops Keep; wiring **Reimplement** |
| Placement / virtualization / safe-zone math | `popover-placement.ts`, `list-window.ts`, `menu-triangle.ts` | Keep | Keep |
| SES boundary, module map, loaders, transpile | `boot/{compartment-loader,module-map,transpile,load-chrome,sandbox-host,launch-visual}.ts` | Keep | Keep |
| `pc-os/*` facade signatures | `capabilities/*` exports | Keep (signatures) | Keep (signatures) |
