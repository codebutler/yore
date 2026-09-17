# App HMR — rebuild the view, keep the window

**Status:** implemented (branch `pumped-dragon`)
**Branch:** `pumped-dragon`

---

## 1. The problem

Editing any file under `js/apps/<id>/` in the Vite dev loop quits and
relaunches the app. The page survives, but the window jumps to the next
cascade slot, every store re-loads, and in-window state is gone. Two layers
force that outcome:

1. **Transport.** `vite.config.mts` stamps every app-local relative import with
   `?yore-app-rev=N` and bumps `N` on any edit under the app. The whole app
   graph is invalidated as one unit; a one-line change to `view.ts` re-imports
   `store.ts`, `engine.ts`, everything.
2. **Lifetime.** `mountView` binds the view's Solid owner to the `Window`
   itself (`window.own(disposeOwner)`; `dispose` = `window.dispose()`). View
   lifetime *is* frame lifetime, so `replaceAppModuleForDevelopment` can only
   `teardownApp → loadApp → show()`.

## 2. Design

### 2.1 Transport: per-module revisions, outside Vite's HMR graph

The first draft of this section said "Vite-native boundary at `index.ts`":
inject `import.meta.hot.accept` into each app index and let Vite propagate.
Built and measured, it duplicated the shell: a Vite update cascades
`lastHMRTimestamp` through every transitive importer of the edited file, so
the re-fetched `index.ts` imported `gui-app.ts?t=…` → `app-registry.ts?t=…`
and forty shell modules loaded a second time beside the live ones. The
callback reached a second registry with no windows. That is why the original
plugin returned `[]` from `handleHotUpdate`, and it still does.

What ships instead:

- `handleHotUpdate` (app source only) walks the edited file's app-local
  importers through Vite's module graph, stopping at `index.ts`, and stamps a
  fresh revision on exactly those modules, then sends `yore:app-update` and
  returns `[]`.
- `resolveId` resolves each app-local relative import to
  `?yore-app-rev=<that module's revision>`; untouched modules keep their URL
  and therefore their live instance.
- `js/dev-hmr-client.ts` re-imports `index.ts?yore-hmr-entry=<rev>` and hands
  the module to `hotReplaceApp` (`js/dev-hmr.ts`).
- Anything outside `js/apps/`, plus `manifest.ts`, is a `full-reload`.
- Effect: editing `view.ts` re-evaluates `view.ts` and `index.ts` only.
  `store.ts` / `engine.ts` keep module identity, so module-level state
  survives (verified: Tasks' `store.ts` was not re-fetched).

### 2.2 Kernel: content generations

`WidgetNode.beginContentGeneration(): Dispose` marks the widget's own state
(layout/paint/content/control/semantics/interactions), its children, its
event handlers, and its `own()` cleanups. Disposing the generation:

- disposes every child added since the mark,
- runs the cleanups registered since the mark (reverse order) and drops them,
- drops the event handlers registered since the mark,
- restores the six state areas to the mark (removed keys patch as `undefined`,
  which the renderer already treats as "clear").

Generations nest: disposing an outer generation also retires any inner one
begun after it; a retired generation's dispose is a no-op. Disposing the
widget itself retires all generations.

`Window` overrides it to also clear the window key handler
(`set-key-handler null`). The frame — title, geometry, z-order, minimized
state, close wiring — is untouched.

`mountView`'s `dispose` disposes a generation instead of the window. Every
production caller of a view's `dispose` runs from `onQuit` / `onClose` /
`onWindowClose`, where the registry removes the window anyway, so behavior is
unchanged there.

### 2.3 `toolkitApp`: release / adopt

`toolkitApp` opens a content generation around each `build(window)`. It
publishes an optional `development` seam on the instance:

- `owns(window)` — this instance built that window's content.
- `release(window)` — old `hooks.onQuit(value)`, dispose the generation, drop
  the value.
- `adopt(window)` — new generation, `build(window)`, remember the value, run
  `hooks.onShow(value)` if the window is not minimized.

The close hook reads the window's *current* value through a per-window
indirection, since `onWindowClose` is once-per-window and a rebuilt window
must fire the new module's `onClose`, not the old one's.

### 2.4 Registry

`replaceAppModuleForDevelopment`:

- **Hot path** when the old and new instances both expose `development`, the
  old one owns every live window, and the record has no tray icon (a tray
  app's old `onQuit` may remove the icon and its new `onShow` may not restore
  it; follow-up): release
  each window, swap `rec.module` / `rec.instance`, adopt each window. Record
  resources (`proc.*` timers, frames, teardowns) are *not* swept — the stores
  that registered them are still live.
- **Fallback** (everything else — instanceKey editors, tray apps, non-factory
  modules): today's teardown/remount, now capturing each window's frame rect
  before teardown and restoring it after `show()`.

### 2.5 Deferred

Per-view signal handoff (`hot.data`-style). View signals reset on rebuild;
only module/store state survives.

## 3. Verification

- bun: kernel generation tests (baseline restore, nested both orders, second
  build renders identically); view dispose keeps the frame.
- agent-browser on the Vite server: Calc open → edit `view.ts` → same rect,
  no relaunch, page marker alive (display resets to 0 by design). Tasks → edit
  `view.ts` → no store reload. Edit `sdk/gui/*` → full reload.
