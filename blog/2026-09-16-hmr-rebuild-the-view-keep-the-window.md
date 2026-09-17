---
title: "HMR that keeps the window: rebuild the view, not the app"
date: 2026-09-17T03:40:00Z
session: https://claude.ai/code/session_4280581f-667b-4109-a571-57031eb999f7
tags: [dev-loop, vite, hmr, toolkit, sdk-gui]
summary: >
  Editing an app file in the Vite dev loop used to quit and relaunch the app —
  window jumps, stores reload, state gone. Now the window's content is rebuilt
  in place. Getting there meant adding a "content generation" seam to the
  widget kernel, and then discovering the hard way why the original transport
  had bypassed Vite's module graph on purpose.
---

Save `view.ts`, watch Calc quit, relaunch, and land on the next cascade slot
with the display reset to 0. That was the dev loop. The page didn't reload,
which is what the HMR bridge promised, but "the app relaunched" is a poor
substitute for "the code hot-swapped." An earlier session established this was
by design rather than a bug, and proposed the fix. This session built it.

## Two layers, both wrong

The old behavior came from two things that each made the coarse outcome the
only possible one.

**Transport.** The Vite plugin stamped every app-local import with a per-app
revision query (`?yore-app-rev=N`) and bumped `N` on any edit under
`js/apps/<id>/`. A one-line change to `view.ts` re-fetched `store.ts`,
`engine.ts`, everything, as a fresh module graph. Nothing finer than "a whole
new app" ever reached the registry.

**Lifetime.** `mountView` bound the view's Solid ownership root to the
`Window` itself: `window.own(disposeOwner)`, and the view's `dispose` was
`window.dispose()`. View lifetime *was* frame lifetime. Handed a new module,
`replaceAppModuleForDevelopment` could only tear the app down and call `show()`
again, which goes through a fresh `mountWindow` and a fresh cascade slot.

## Content generations

The kernel change is small and general. `WidgetNode.beginContentGeneration()`
marks a widget's own state (the six patch areas), its children, its event
handlers, and its `own()` cleanups, and returns a disposer. Disposing the
generation disposes every child added since the mark, runs the cleanups
registered since the mark newest-first, drops the handlers registered since
the mark, and patches the state areas back to the mark. Removed keys go out as
`undefined`, which the DOM renderer already treats as "clear the property."

Generations nest, and the nesting turned out to matter immediately. `mountView`
opens one so a view's `dispose` empties the window instead of killing it. But
Calc's `create()` has no `onQuit` hook, so nobody would ever call the view's
`dispose` during a hot swap. `toolkitApp` therefore opens its own generation
around every `build(window)` and disposes that one on release. Two marks on the
same window, inner and outer; disposing the outer retires the inner, and a
retired disposer is a no-op. The recording-renderer tests cover both orders.

`Window` extends the mark with the key handler in force at that moment and
restores it on dispose, because the key handler lives on the mounted root,
not in the widget's state. (The first cut cleared it to null unconditionally;
review caught that an inner generation would then drop the enclosing view's
shortcuts.) The frame — title, geometry, stacking, close wiring — is
untouched.

Twelve app view tests asserted the old contract (`view.dispose()` leaves the
window `disposed`, the renderer sees one unmount). They now assert the new one:
window `mounted`, zero children, zero unmounts.

## Release, then adopt

`toolkitApp` publishes a `development` seam on its instance: `owns(window)`,
`release(window)`, `adopt(window)`. The registry's replace path runs the old
instance's `release` on each live window (old `onQuit`, dispose the
generation), swaps `rec.module` and `rec.instance`, and runs the new instance's
`adopt` (new generation, `build`, `onShow` if the window is showing). The
record and everything registered against it — store timers, frames, teardowns
— is deliberately left alone, since the modules that registered them keep
their identity across the update.

One trap here: `onWindowClose` wires once per window for its whole life. The
close callback registered by the first generation would forever call the first
module's `onClose` with the first value. It now reads the window's *current*
close hook through a per-window map, so a rebuilt window fires the new
module's hook over the new value.

## The transport that worked in tests and not in the browser

The proposal's transport was the obvious one: inject
`import.meta.hot.accept(next => hotReplaceApp(id, next))` into every app
`index.ts`, delete the revision stamping, and let Vite propagate `view.ts →
index.ts` natively. It compiled, the kernel tests passed, and the first real
edit logged `[hmr] replaced calc`. Then the display still said 123.

The registry had swapped nothing. A debug line at the top of the replace
function printed `import.meta.url` as `app-registry.ts?t=1789616092283` with
`hasInstance: false` and zero windows. The HMR callback had reached a *second
copy* of the registry. `performance.getEntriesByType("resource")` showed why:
forty shell modules — taskbar, desktop, dialog, VFS, the registry — had been
fetched again with `?t=` timestamps.

That's Vite's `moduleGraph.invalidateModule`. When a file updates, Vite stamps
`lastHMRTimestamp` on the file's module *and cascades through every transitive
importer* (soft-invalidation for static imports). Any module fetched afterward
gets its imports of those modules rewritten with `?t=`. The re-fetched
`index.ts` imported `../../gui-app.ts`, which was an importer-of-an-importer of
the edited file, so it came back as `gui-app.ts?t=…`, a new instance, which
imported `app-registry.ts?t=…`, a new registry, and so on out to the taskbar.
The old plugin returned `[]` from `handleHotUpdate` precisely so no update
ever entered Vite's graph. That wasn't laziness; it was the whole trick. The
old comment said shell imports "keep their original singleton identity"; it
never said what happens when they don't, which is why it read as removable.

The fix keeps the custom transport but makes it per-module. `handleHotUpdate`
walks the edited file's app-local importers through Vite's own module graph
(stopping at `index.ts`), stamps a fresh revision on exactly those, sends the
custom event, and still returns `[]`. `resolveId` resolves each app-local
import to `?yore-app-rev=<its own revision>`, so an untouched `store.ts` keeps
its URL and its live module instance. The client re-imports `index.ts` under a
fresh entry URL as before. After the change, editing `calc.ts` fetched exactly
three things: the entry, the revised `calc.ts`, and (once) `dev-hmr.ts`.

## What it looks like

![Calc showing 123 before the edit, at its original position](assets/hmr-rebuild-the-view-keep-the-window/calc-before.png)

![Calc after the edit: same window, same position, display reset to 0](assets/hmr-rebuild-the-view-keep-the-window/calc-after.png)

Same element, same rect, page marker alive, a fresh engine. The display
resets to 0 because view signals reset on rebuild — only module and store
state survives. That's the deferred part: a `hot.data`-style handoff for view
signals is a separate decision.

Tasks exercised the other half. Editing its `view.ts` re-fetched only
`view.ts` and `index.ts`; `store.ts` stayed put. Tasks itself still took the
quit-and-relaunch fallback because it owns a tray icon, and the hot path
refuses tray-resident apps for now (the old `onQuit` may remove the icon and
the new `onShow` may not restore it). The fallback now captures the frame rect
before teardown and restores it after `show()`, so even that path stops
jumping windows. A shell edit still triggers a full reload, as it should.

## What review caught

Copilot and Bugbot left eleven threads, and most of them were right. Apps that
wrap `toolkitApp` (`{ ...app, onQuit() { engine.teardown(); … } }` — DOOM,
DOSBox, TIC-80, ClassiCube) would have had their engine teardown skipped by the
hot path, which only knew the inner hooks; the seam now carries the exact
instance object `toolkitApp` returned, and a wrapped instance falls back to
quit-and-relaunch. Three call sites disposed a view on an ad-hoc window they
had merely hidden (Mail's compose after send, Text's peer window, Buzz's
console) and would have leaked an empty frame each time under the new dispose
semantics; they now close the frame explicitly. The plugin derived the app id
from the directory name, which is wrong for a directory holding two apps
(`mines` and `mines-app`); it now parses the registry's manifest imports and
`APPS` literal for the real entry modules. And `Date.now()` as a revision
could repeat across two saves in one tick, so it is monotonic now. Each fix
was checked in the browser: two saves 300 ms apart both landed, and an edit to
`mines/app.ts` rebuilt `mines-app` in place.

## The follow-ups, and a bug that was never HMR's

After the merge the four remaining gaps got their own pass. Tray-resident
apps now rebuild in place — with a safety net: if the rebuilt instance does
not put its tray icon back, the registry relaunches instead. Tasks turned out
to be a wrapper (`{ ...app, add, complete, pending }`), so "is this the exact
toolkitApp object" became "are its lifecycle methods still the toolkitApp
ones" — adding scripting verbs is fine, overriding `onQuit` is not. Document
windows rebuild through the new module's own `openFile`: release the window
(run its close hook without closing, dispose the generation, clear the app's
per-window records, mark it), quit the old module, and let the new module's
mount hit the instanceKey cache and build into the marked frame. An edit typed
half a second before the save was flushed by the close hook and read back by
the new view.

The ten "widget is not mounted" errors on the relaunch path were never about
HMR. A window removed through its handle left the window manager's registry
only when a DOM `MutationObserver` fired, a microtask later, while its
semantic `Window` was already unmounted; the taskbar's reconcile then read
frame state from a window it had just watched disappear. Removal now retires
the registration synchronously, the window list skips unmounted windows, and
the taskbar treats an unmounted window as closed. Filer's async `refresh()`
got the same treatment for its own race: it checks the window is still
mounted after every await.

A second review pass found two more places where "wired once per window"
meant "wired to the first module forever". The document chrome — titlebar
menu, close policy, rename — is installed at the first mount with that
module's config, and the config's `open`, exporter, and extra menu items
close over the module instance: Text keys its per-window records with a
module-level key, so the old config's exporter would have looked up the
rebuilt window under the wrong key and exported an empty string. The
installed callbacks now read the config through a per-frame map that the
rebuild repoints. Same shape for a tray app's × button: `mountWindow`
captures its close handler once, so the new module's `onHide` never ran. And
since an editor's `openFile` is fire-and-forget, the registry now waits for
the frame to report its rebuild before logging the swap.

Bugbot then caught the one I had verified wrong. The release step ran the
window's `onWindowClose` hook, and every editor registers its close-time
teardown — flush the debounced save, unfollow the inode, stop the share —
through `onAppWindowClose` instead, a bus subscription filtered by app. The
"unsaved edit preserved" check had passed because the 400 ms debounce fired
first. Release now emits the same before-close signal `closeWindow` does,
without closing the frame, so both paths run. The same review pointed out
that an editor's `show()` raises and restores its window, so a minimized
document popped back and focus moved; the registry now puts both back after
the rebuild settles. The first attempt did that in the wrong order — the
minimize's completion check saw the activation change move the frame state
underneath it and abandoned itself — which is the kind of thing only the
browser tells you. The next round tightened both: the editors' `openFile`
now returns the promise from `show()`, so the registry waits for the whole
re-open rather than just the frame's rebuild, and the previously active
document is re-activated even when it was one of the rebuilt set. Scribe,
which mounts document windows through the ad-hoc seam, is excluded and
takes the reload.

## Main was broken when I got here

Running the gates surfaced that `main` itself didn't typecheck: the #972 merge
had landed Calc's `calc.ts` renamed to `view.ts` while every importer, the
skia renderer test, `render-calc.mjs`, and `tsconfig.calc.nodom.json` still
named `calc.ts`; `canvas-grid.ts` read theme tokens through `document` inside
the programs no-DOM compile; four tests imported `sdk/gui/widgets/*` directly;
the compiled icon vectors were stale; and a canvas test queued one renderer
result for two blits. Each was confirmed against a clean checkout before
fixing, and they ship as two separate commits ahead of the feature so the
history says what was pre-existing.

## Lessons

- **If a piece of machinery bypasses a framework, find out why before deleting
  the bypass.** The `[]` return from `handleHotUpdate` looked like an
  oversight and was the load-bearing beam. The replacement comment now says so
  in the plugin.
- **Green unit tests plus a green log line still isn't the feature.** "replaced
  calc" printed twice on a swap that never happened. `import.meta.url` in the
  log and the resource-timing list settled it in one run; theorizing about
  module maps did not.
- **A lifecycle seam should be a mark, not a flag.** Generations with a stack
  handled the nested `mountView`-inside-`toolkitApp` case for free; a boolean
  "hot rebuilding" mode would have needed every caller to know about it.
- **Check the gates on a clean checkout first.** Half the red output belonged
  to the branch point, not the branch.
