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
  importers through Vite's module graph, stopping at each **registry entry
  module**, and stamps a fresh, monotonic revision on exactly those modules,
  then sends one `yore:app-update` `{ id, entry, revision }` per app reached
  and returns `[]`. Entries come from parsing `sdk/system/apps.ts` (its
  manifest imports + the `APPS` literal) and each manifest's `module:` thunk
  — a directory can hold two apps (`mines` at `index.ts`, `mines-app` at
  `app.ts`), so the directory name is not the id.
- `resolveId` resolves each app-local relative import to
  `?yore-app-rev=<that module's revision>`; untouched modules keep their URL
  and therefore their live instance.
- `shell/dev-hmr-client.ts` re-imports `<entry>?yore-hmr-entry=<rev>` and hands
  the module to `hotReplaceApp` (`shell/dev-hmr.ts`).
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

`Window` extends the mark with the key handler in force at that moment and
puts it back on dispose (null for the outermost generation, the enclosing
view's handler for a nested one). The frame — title, geometry, z-order,
minimized state, close wiring — is untouched.

`mountView`'s `dispose` disposes a generation instead of the window. Nearly
every production caller of a view's `dispose` runs from `onQuit` / `onClose`
/ `onWindowClose`, where the registry removes the window anyway. The three
that disposed a view on an ad-hoc window they had only *hidden* (Mail's
compose after send/discard, Text's peer window after the session stops,
Buzz's script console on release) now `destroyWindowGroup` the frame
explicitly, since dispose no longer removes it for them.

### 2.3 `toolkitApp`: release / adopt

`toolkitApp` opens a content generation around each `build(window)`. It
publishes an optional `development` seam on the instance:

- `owns(window)` — this instance built that window's content.
- `release(window)` — old `hooks.onQuit(value)`, dispose the generation, drop
  the value.
- `adopt(window)` — new generation, `build(window)`, remember the value, run
  `hooks.onShow(value)` (minimized or not — a later restore goes through the
  window manager, never `show()`, so this is the new build's only chance).
- `instance` — the exact object `toolkitApp` returned. Apps that wrap it
  (`{ ...app, onQuit() { engine.teardown(); app.onQuit(); } }`, a `show()`
  that claims the emulator slot — DOOM, DOSBox, TIC-80, Tux Racer,
  ClassiCube, …) expose a different object whose wrapper lifecycle the seam
  cannot see; the registry compares `development.instance === rec.instance`
  and sends those through the fallback.

The close hook reads the window's *current* value through a per-window
indirection, since `onWindowClose` is once-per-window and a rebuilt window
must fire the new module's `onClose`, not the old one's.

### 2.4 Registry

`replaceAppModuleForDevelopment`:

- **Hot path** when the app has exactly one live window with no instanceKey,
  the old and new instances both expose an *unwrapped* `development` seam,
  the old one owns that window, and the record has no tray icon (a tray
  app's old `onQuit` may remove the icon and its new `onShow` may not restore
  it; follow-up): release the window, swap `rec.module` / `rec.instance`,
  adopt it. Record resources (`proc.*` timers, frames, teardowns) are *not*
  swept — the stores that registered them are still live. When the probe
  instance turns out not to qualify, the fallback reuses it instead of
  running the factory a second time.
- **Fallback** (everything else — instanceKey editors, tray apps, non-factory
  modules): today's teardown/remount, now capturing each window's frame rect
  before teardown and restoring it after `show()`.

### 2.5 Follow-up work (landed after the first PR)

- **Tray-resident apps** take the hot path. The old `hooks.onQuit` usually
  removes the tray icon and the new `hooks.onShow` re-adds it (Tasks, Wire,
  Butler all `ensureTray` on show); if the rebuilt instance did *not*
  restore it, the registry logs and falls through to the relaunch, which
  rebuilds the icon. Instances that only add scripting verbs to the toolkitApp
  object (`{ ...app, add, complete }`) still qualify; only overridden
  lifecycle methods (`show`/`hide`/`isVisible`/`onQuit`/`start`/`stop`)
  disqualify.
- **Document instance windows** (`instanceKey` + `document:`): the file's
  inode is the instanceKey, so the argument that opened the window is
  recoverable. `releaseInstanceWindowForDevelopment` runs the window's close
  hook (the app's per-window teardown: flush, unfollow, stop share) without
  closing the frame, disposes the content generation, clears the app's
  per-window records, and marks the window; the registry quits the old
  module and calls the new module's `openFile(entry)` per window, whose
  mount hits the instanceKey cache and rebuilds into the marked frame. Other
  instanceKey windows (folders, notes, IM peers) have no generic open verb
  and still full-reload.
- **Fallback page errors**: a handle-removed window now leaves the window
  manager synchronously (`WindowHandle.remove` runs the disconnect sweep),
  `listSemanticWindows` skips unmounted windows, and the taskbar treats an
  unmounted window as closed instead of reading its frame state.
- **Filer**: its async `refresh()` (VFS subscription, tree clicks,
  navigation) checks the window is still mounted after every await.
- **Document chrome follows the module.** `installDocumentWindow` runs once
  per frame, at the first mount, with that module's `DocumentCfg` — whose
  `open`, exporter, and `extraMenuItems` close over the module instance
  (Text's per-module window-instance key, its share/speak state). The
  installed callbacks now read the cfg through a per-frame map, and the
  instance-window rebuild re-installs with the new module's cfg, so the
  titlebar menu of a rebuilt window runs new code (verified: "New" from the
  menu opened a window built by the new module).
- **Tray-app × follows the module.** `mountWindow`'s `onClose` is captured at
  the first mount for the life of a singleton window; `toolkitApp` routes it
  through a per-window hide hook, so the rebuilt module's `onHide` runs
  (verified with the app's render teardown).
- **Release runs the real close-time teardown.** The editors register
  flush / unfollow / share-stop through `onAppWindowClose`, a
  `TOPIC_BEFORE_CLOSE` subscription — not the per-window `onWindowClose`
  hook the first cut ran. `releaseInstanceWindowForDevelopment` now emits
  `TOPIC_BEFORE_CLOSE` for the frame (without closing it), which reaches
  both, so an in-debounce edit is flushed and `followById` is unsubscribed
  before the generation is disposed.
- **The document rebuild is awaited, and restores what the user had.** The
  six editors' `openFile` now return `show()`'s promise, so the registry
  waits for the whole re-open — mount, file read, editor fill, per-window
  wiring — before it acts; `instanceWindowRebuilt(window)` (the frame's own
  rebuild signal, 5 s bound) backstops an `openFile` that resolves without
  reaching the mount. It then re-activates the window that was active before
  the edit (with several documents open, the last `openFile` would otherwise
  win) and re-minimizes any document that was minimized, activation first —
  a minimize whose frame state moves underneath it abandons itself. An
  `openFile` that throws or never rebuilds the frame returns `false`, and
  the dev loop reloads the page — the released frame has no in-page recovery.
- **Only `mountToolkitInstanceWindow` windows qualify.** Scribe mounts
  `instanceKey` + `document` windows through the ad-hoc `mountToolkitWindow`
  seam, which keeps no per-window build to replay; `isInstanceWindow` gates
  the path, and Scribe takes the full reload.
- **Teardown ordering, checked.** `WindowHandle.remove` now runs the
  disconnect sweep synchronously, which moves the frame's `mounted.dispose()`
  and the window manager's unregister inside `sweepRecord`. Measured in the
  browser: `killApp` and `quitApp` on a tray app (Tasks) and a document app
  (Text) each fire `onQuit` exactly once with zero page errors.

### 2.6 Deferred

Per-view signal handoff (`hot.data`-style). View signals reset on rebuild;
only module/store state survives.

## 3. Verification

- bun: kernel generation tests (baseline restore, nested both orders, second
  build renders identically); view dispose keeps the frame.
- agent-browser on the Vite server: Calc open → edit `view.ts` → same rect,
  no relaunch, page marker alive (display resets to 0 by design). Tasks → edit
  `view.ts` → no store reload. Edit `sdk/gui/*` → full reload.
