# Quit teardown: route `quitApp` through the window close flow

## Problem

Right-clicking B.U.T.L.E.R.'s tray icon and choosing **Quit** removes the tray
icon but leaves the window on screen. The same latent bug exists in any app
whose user-facing Quit calls `quitApp(id)`.

### Root cause

A running app's resources (windows, tray icons, timers, listeners, …) are
tracked on its `ProcessRecord` in `js/app-registry.js`. `sweepRecord(rec, id)`
tears all of them down, and both `killApp` and `maybeQuit` call it. **`quitApp`
does not.** It is purely cooperative:

```js
export function quitApp(id) {
  const rec = processes.get(id);
  if (!rec) return;
  try { rec.instance?.onQuit?.(); } catch (e) { ... }   // ask nicely
  Promise.resolve().then(() => {
    const cur = processes.get(id);
    if (cur && !cur.isAlive()) {        // only drops if app cleaned itself up
      cur.instance = null;
      processes.delete(id);
    }
  });
}
```

`quitApp` calls the app's `onQuit()` and then drops the record **only if**
`isAlive()` is already false. butler's `onQuit()` removes its tray icon and
unloads the LLM but never closes its window, so: tray vanishes (onQuit did it by
hand), `isAlive()` still sees the live window → record kept → window orphaned.

This is a foot-gun, not a butler-specific bug. The contract is implicit: the
registry tears everything down on **kill**, but **quit** leans entirely on each
app remembering to manually close its own windows in `onQuit()`. Several apps
(egg, wire, stickies) only work today because they *do* hand-roll that removal —
each independently working around this missing sweep.

### Why the obvious fix is wrong

Making `quitApp` call `sweepRecord` (i.e. converging quit with kill) would close
the window, but `sweepRecord` does a raw `winEl.remove()`. That **bypasses the
unsaved-changes and draft-delete prompts**, which live entirely on the
window-close path (`closeWindow` → `win._closePrompt` / `confirmDiscardChanges`
in `js/window-actions.js`). Quitting an app with unsaved work would silently
discard it with no chance to cancel. Quit must remain prompt-aware and
cancellable.

Recent collab work makes this sharper. Window-child dialogs now tear themselves
down by listening for `TOPIC_BEFORE_CLOSE` — e.g. `makeShareInfo` in
`js/collab/share-dialogs.js` `destroy()`s the share-info dialog when its parent
document window closes. `closeWindow` emits `TOPIC_BEFORE_CLOSE` in its
`finish()` step; a raw `sweepRecord` does **not**. So routing Quit through the
close flow isn't only about prompts — it's also what fires the teardown hooks
these window-child lifecycles depend on. A raw sweep would leave the share-info
dialog orphaned on screen after its document quit.

## Design

Route Quit through the existing, prompt-aware close flow, then tear down the
leftover footprint. This keeps all prompt logic in its one home and gives every
app (documents, dirty clusters, tray apps) correct, consistent behavior.

Quit and kill therefore stay distinct:

- **Quit** — graceful, cancellable. Drives each window through the real
  `closeWindow` flow (honoring `_closePrompt`, `_closeAction`, and the
  discard-changes dialog), then sweeps the remaining non-window footprint.
- **Kill** — forceful. `sweepRecord` raw-removes everything; no prompts, no
  cancel. The escape hatch for a wedged app. Unchanged. (Note: because kill
  skips `closeWindow` it does not emit `TOPIC_BEFORE_CLOSE`, so window-child
  dialogs like share-info are not torn down by their own hook on a kill — an
  accepted limitation of the forceful path, not a regression this work
  introduces.)

### 1. `closeWindow` reports whether it closed — `js/window-actions.js`

`closeWindow(winOrChild)` currently returns void and resolves its prompts
internally. Make it return `Promise<boolean>` — resolves `true` when the close
proceeds (after `_closeAction`/hide is invoked), `false` when the user cancels a
`_closePrompt` or the discard-changes dialog. The existing × button callers
ignore the return value, so they are unaffected.

Concretely, the three terminal branches of `closeWindow` resolve the promise:
the `_closePrompt` branch resolves with the prompt's boolean (running `finish()`
only on `true`); the `clusterHasDirty` branch likewise; the fall-through
resolves `true` after `finish()`.

### 2. `quitApp` becomes graceful, cancellable, re-entrant-safe — `js/app-registry.js`

```js
export async function quitApp(id) {
  const rec = processes.get(id);
  if (!rec || rec._quitting) return;   // re-entrancy guard (see amp, below)
  rec._quitting = true;
  try {
    // Close each cluster through the real close flow (prompts honored).
    // Lead/ungrouped windows only — closeWindow handles cluster members.
    const leads = appWindows(id).filter(
      (w) => !w.hasAttribute('group') || w.hasAttribute('group-lead'),
    );
    for (const w of leads) {
      const closed = await closeWindow(w);
      if (!closed) return;             // user cancelled → abort quit; tear down nothing
    }
  } finally {
    rec._quitting = false;
  }
  teardownApp(id);                     // onQuit() + sweepRecord + visual stop + drop record
}
```

- **Cancel aborts the whole Quit.** Windows are closed one cluster at a time;
  the first `closeWindow` that resolves `false` aborts — the app keeps running.
  Clusters already closed before that point stay closed (matches the standard
  macOS-style Quit gesture).
- **`teardownApp(id)`** is a shared helper extracted from the current `killApp`
  body: best-effort `onQuit()` → `sweepRecord(rec, id)` → `stop()` for visual
  kinds → `rec.instance = null` → `processes.delete(id)` →
  `notifyProcessesChanged()`. `killApp` keeps calling it directly with **no**
  prompt step (forceful path).
- **Re-entrancy guard.** amp wires `onClose: () => quitApp('amp')`, which
  `app-mount` turns into `win._closeAction = () => quitApp('amp')`. Without the
  guard, `quitApp` → `closeWindow` → `_closeAction` → `quitApp` loops forever.
  The `rec._quitting` flag makes the inner call a no-op; the outer quit's
  `teardownApp` removes amp's windows.

### 3. Fade polish

`teardownApp`'s `sweepRecord` removes windows synchronously. To avoid windows
popping out instead of fading on Quit, defer the sweep by the existing
`SHOW_HIDE_MS` so the `closeWindow` fade-out completes first. (Implementation
detail; not load-bearing for correctness.)

### 4. Doc comments

Update the header comments for `onQuit` / `quitApp` / `killApp` in
`js/app-registry.js` to state the new contract:

- `onQuit()` = flush side effects only (save state, stop audio, unload models,
  cancel network). The registry owns window/tray/timer/listener teardown via
  `sweepRecord`. Apps no longer need to close their own windows in `onQuit()`.
- `quitApp` = prompt-aware, cancellable teardown (routes through `closeWindow`).
- `killApp` = forceful teardown (no prompts).

## Redundant-teardown cleanup

These apps hand-roll window/tray removal in `onQuit()` to work around the
missing sweep. Once `quitApp` sweeps, the lines below are redundant and should
be removed in the same pass (everything else in their `onQuit()` is genuine
side-effect flushing and stays):

| App | Lines to remove from `onQuit()` |
|-----|---------------------------------|
| `js/apps/butler/index.js` | `tray.remove(TRAY_ID)` |
| `js/apps/egg/index.js` | `if (win) hideWindowGroup(win);` and `removeTray('egg');` |
| `js/apps/wire/index.js` | `const w = wireWin(); if (w) w.remove();` and `removeTray('wire');` |
| `js/apps/stickies/index.js` | `tray.remove(TRAY_ID)` (keep the per-sticky `tearDownWindow` loop — real cleanup) |

### Explicitly out of scope

- **doom** — calls `await onQuit()` *directly* from its restart path, and its
  manual `cb-window[app="doom"]` eviction exists to serve that self-call, not
  the registry. The sweep won't run on a direct `onQuit()` call, so its eviction
  must stay. Refactoring doom's restart to go through the registry is a separate
  concern.
- Document apps' draft-trash logic (`_closeAction` → `vfsMoveToTrash`) is
  **unchanged** — routing quit through `closeWindow` runs it correctly, which is
  the whole reason quit goes through the close flow rather than a raw sweep.

## Verification

Visual reproduction in Playwright against the running dev server:

1. **butler (the reported bug):** launch → right-click tray icon → Quit →
   confirm **both** the window and the tray icon disappear. Relaunch → confirm a
   clean fresh instance (greeting re-runs, no stale state).
2. **Document app with unsaved changes (e.g. Page draft):** type into a new
   draft → Quit → confirm the "Delete this draft?" prompt appears; **Cancel**
   leaves the app running with the window intact; re-Quit → **Delete** trashes
   the draft and tears the app down.
3. **amp:** Quit from its menu and via the × button → confirm it tears down with
   no infinite loop / stack overflow (watch the console).
4. **Multi-window cancel:** with two windows of one app open (one dirty), Quit →
   Cancel the dirty one → confirm the app stays running.
5. **Sharing teardown:** start a share session in a document app (text or
   paint), open the share-info dialog, then Quit → confirm the share-info dialog
   disappears with the window (verifies `TOPIC_BEFORE_CLOSE` fires on the quit
   path).
6. `bunx tsc -p jsconfig.json` clean.

## Files touched

- `js/window-actions.js` — `closeWindow` returns `Promise<boolean>`.
- `js/app-registry.js` — rewrite `quitApp`; extract `teardownApp`; update header
  comments.
- `js/apps/butler/index.js`, `js/apps/egg/index.js`, `js/apps/wire/index.js`,
  `js/apps/stickies/index.js` — trim redundant manual teardown.
