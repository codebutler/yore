# `js/platform/` is a PRIMITIVE RENDERER — everything else is agnostic

## The model

The platform layer (`js/platform/`, today only `dom/`) is **a renderer for a small
PRIMITIVE set — nothing more.** Each platform decides how to realize each primitive
as a native node:

| primitive   | DOM realization        |
|-------------|------------------------|
| `Box`       | `div`                  |
| `Text`      | `span`                 |
| `TextInput` | `input` / `textarea`   |
| `WebView`   | `iframe`               |
| `Canvas`    | `canvas`               |
| `TableView` | tanstack-table (perf)  |
| `Image`     | `img`                  |

Beyond realizing primitives, the platform exposes only the **irreducible host I/O**
the agnostic layer cannot do itself:

- `realize(spec) → node` / reactive maintenance of the node tree
- `measure(node) → rect` (rendered geometry)
- a global **event source**: subscribe to document-level pointer / keyboard /
  viewport events (raw host events; the agnostic layer projects them to inert)
- inject global style (emotion)
- `mountInBody(spec, z) → handle`

That is the ENTIRE platform contract. **No `Window`/`Menu`/`Dialog`/`Sheet`/`Toast`,
no product concepts (`taskbar`/`marquee`/`desktop`/`dock`/`tray`/`start`), and no
`WindowingHost`/`InputHost`/`Projection`/`DialogHost`/`MenuHost`/`VisualHost` as
*platform* services.** Acceptance: swap the renderer impl and everything above the
platform line is pixel-identical with zero changes.

## Where the `*Host` abstractions live: the AGNOSTIC layer (`js/runtime`)

`WindowingHost`/`InputHost`/`Projection`/`DialogHost`/`MenuHost`/`VisualHost` are
real, useful abstractions — they live in `js/runtime`, built ON TOP of the
primitives + the platform's host-I/O seam:

- **WindowingHost** (`js/runtime`) — window registry / geometry / z / focus /
  sheet-follow, over positioned `Box` specs. Sets geometry as Box style; the WM
  already lives here.
- **InputHost** (`js/runtime`) — drag / keyboard-broker / marquee policy. Composes
  primitive `onPointerDown`/`onKeyDown` handlers + the platform event source,
  projecting raw host events to inert.
- **Projection** — the inert event/payload TYPES + sanitizer policy are agnostic
  (`js/ui/types` + `js/runtime`); only the raw host-object extraction runs at the
  renderer's event seam.
- **DialogHost / MenuHost / VisualHost** (`js/runtime`) — agnostic compositions of
  windows + the host-I/O seam (`DialogController`/`MenuController`/`MenuNav` already
  live here). A dialog/menu/visual-surface IS a window.

`js/ui` holds the inert specs (`Window`, `Menu`, `DialogWindow`, `Toast`,
`ListView`) — pure data made of primitives. `js/chrome`/`js/apps` are no-DOM
compartments emitting specs.

## Current → end-state file map

**Stays in `js/platform/dom/` (the primitive renderer + host-I/O seam):**
`renderer/primitives-impl.ts`, `renderer.ts`, `renderer-instance.ts`,
`emotion-css.ts`, `global-emotion.ts`, `base-sheets.ts`, `host-hooks.ts`,
`mount-window-host.ts` (→ `mount.ts`), `index.ts` (provider). The renderer realizes
the FULL primitive set incl. `WebView→iframe` and `TableView→tanstack`. The
genuine host-I/O — `measure`, the global pointer/keyboard/viewport **source**, the
`draw-surface` projection for `Canvas` — stays as renderer-adjacent platform code.

**Moves UP (out of `js/platform/`):**

| current (`js/platform/dom/…`)                          | end state                                                              |
|--------------------------------------------------------|------------------------------------------------------------------------|
| `renderer/widgets/window.tsx` (appearance)             | `js/ui/widgets/window.tsx` — inert `Window` spec from primitives       |
| `renderer/widgets/window.tsx` (drag/resize/focus)      | `js/runtime/windowing/` — `WindowingHost`                              |
| `renderer/widgets/list-view.tsx`                       | `js/ui` inert `ListView` spec (recipe exists)                          |
| `dialog/dialog-host.tsx`                               | `js/runtime/dialog/` — `DialogHost` (uses `DialogController`)          |
| `dialog/menu-host.tsx` + `menu-surface.tsx`            | appearance → `js/ui/widgets/menu.tsx`; open/placement → `js/runtime`   |
| `dialog/menu-keyboard-nav.ts`                          | `js/runtime` `MenuNav` (dedupe vs existing `menu-nav.ts`)              |
| `dialog/sheet-host.ts`                                 | `WindowingHost` sheet-follow capability (`js/runtime`)                 |
| `input/{keyboard,pointer,viewport}-engine.ts`          | platform event **source** stays; drag/key/marquee policy → `js/runtime/input/` `InputHost` |
| `projection/{event,drag-payload,draw-surface}.ts`      | inert types → `js/ui`; extraction called at renderer seam              |
| `surfaces/visual-manager.ts`                           | `js/runtime` — `VisualHost` over `mountInBody`                         |
| `windowing/{windows,window-dom}.ts`                    | `js/runtime/windowing/` — `WindowingHost` (geometry = Box style)       |
| `contract/{windowing,input,projection,dialog,surfaces}.ts` | DELETED — those are agnostic-layer types, not platform interfaces  |

`contract/` collapses to `renderer.ts` (the Renderer + primitive kinds) + `index.ts`
(the provider/`Platform` shape) only.

## Work order (hand-built, single-threaded — one coherent model, not a workflow)

Each stage keeps the app fully working (windows/menus/dialogs behave identically),
`tsc` 0, `escape-e2e` ALL BLOCKED, pixel parity held; commit per stage by explicit
path with the committed-subset build verified.

1. **Window appearance → `js/ui/widgets/window.tsx`** (inert spec); its behavior
   (drag/resize/focus/sheet) → `js/runtime/windowing/`. Rewire `dialog-window.tsx`
   + every Window consumer to import from `js/ui`.
2. **WindowingHost → `js/runtime/windowing/`** — fold `windowing/windows.ts` +
   `window-dom.ts` + `sheet-host.ts`; geometry/z become Box style the renderer
   applies; `measure` is the only platform call. Delete `contract/windowing.ts`.
3. **Menu** — appearance into `js/ui/widgets/menu.tsx`; open/placement/cascade as
   `js/runtime` policy (`MenuController`/`MenuNav` + `computePlacement` + `measure` +
   popup z). Delete `menu-surface.tsx`/`menu-host.tsx`/`menu-keyboard-nav.ts` +
   `contract/dialog.ts`'s `MenuHost`.
4. **Dialog** — `openDialog` as `js/runtime` `DialogHost` composing `Window` +
   `DialogController`. Delete `dialog-host.tsx` + `DialogHost` from contract.
5. **Input** — keep the platform event SOURCE; move drag/keyboard/marquee policy to
   `js/runtime/input/` `InputHost`. Delete `contract/input.ts`.
6. **Projection** — extraction at the renderer event seam; inert types in `js/ui`.
   Delete `contract/projection.ts`.
7. **Visual** — `VisualHost` in `js/runtime` over `mountInBody`. Delete
   `surfaces/`, `contract/surfaces.ts`.

## Done

`ls js/platform/dom` = the primitive renderer + host-I/O seam only (no
window/menu/dialog/sheet/toast/input/projection/surfaces/windowing files); `contract/`
= `renderer.ts` + `index.ts`; the `*Host` abstractions live in `js/runtime`; `tsc` 0;
`menu-e2e` 23/23; `dialog-e2e` baseline; `escape-e2e` ALL BLOCKED; desktop / windows /
dialogs / menus behave identically to v1 (pixel parity held).
