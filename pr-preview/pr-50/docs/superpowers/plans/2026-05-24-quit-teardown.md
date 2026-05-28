# Quit Teardown Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make a user-facing **Quit** actually tear the app down — close its window(s) *and* drop the process record — while honoring per-window unsaved-changes / draft-delete prompts and remaining cancellable.

**Architecture:** Route `quitApp` through the existing window close flow (`closeWindow`, which owns all the prompts and now reports whether it closed or was cancelled), then sweep the leftover non-window footprint via a shared `teardownApp` helper. `killApp` stays forceful (sweep only, no prompts). The fix is confined to two files; no app code changes.

**Tech Stack:** Vanilla ES modules, no build step. Checked-JS via `jsconfig.json` (`bunx tsc`). DOM/lifecycle behavior is verified in Playwright against a running dev server (per `CLAUDE.md` — this code is not unit-testable headless because it operates on live `cb-window` elements and imports DOM-coupled modules; there are no `bun test` units for it).

**Before you start:** Eric usually has a dev server running — **ask him for the URL/port**; do not start your own server.

---

## Background the engineer needs

- **Process records.** Every running app has a `ProcessRecord` in `js/app-registry.js` tracking its windows, tray icons, timers, listeners, etc. `sweepRecord(rec, id)` tears all of them down.
- **The bug.** `quitApp` today only calls the app's `onQuit()` and drops the record *if* it's already `!isAlive()`. It never calls `sweepRecord`. butler's `onQuit()` removes its tray icon but not its window, so on Quit the tray vanishes and the window is orphaned.
- **The close flow.** `closeWindow(win)` in `js/window-actions.js` is what the window's × button calls. It honors `win._closePrompt` (app confirm, e.g. document "Delete this draft?"), the dirty-cluster discard-changes dialog, and `win._closeAction` (app override, e.g. document trash-the-draft, or amp's "× means quit"). It currently returns `void`.
- **Why route Quit through it:** that's the one place prompts live, and it emits `TOPIC_BEFORE_CLOSE` — which window-child dialogs (e.g. the share-info dialog, `makeShareInfo` in `js/collab/share-dialogs.js`) now listen on to tear themselves down. A raw sweep would skip the prompts *and* orphan those dialogs.
- **Re-entrancy hazard:** amp wires `onClose: () => quitApp('amp')`, which `app-mount` turns into `win._closeAction = () => quitApp('amp')`. Routing Quit through `closeWindow` (which calls `_closeAction`) would loop forever without a guard.

---

## File Structure

- **`js/window-actions.js`** (modify) — `closeWindow` returns `Promise<boolean>`; export the `SHOW_HIDE_MS` fade constant.
- **`js/app-registry.js`** (modify) — import `closeWindow` + `SHOW_HIDE_MS`; add a `_quitting` field to `ProcessRecord`; extract `teardownApp`; rewrite `quitApp`; route `killApp` through `teardownApp`; update the `onQuit` header comment.

No other files change.

---

## Task 1: `closeWindow` reports whether it closed

**Files:**
- Modify: `js/window-actions.js` (line 36, lines 270–309)

- [ ] **Step 1: Export the fade constant**

In `js/window-actions.js`, line 36 currently reads:

```js
const SHOW_HIDE_MS = 500;  // matches .fade-in transition in base.css
```

Change it to:

```js
export const SHOW_HIDE_MS = 500;  // matches .fade-in transition in base.css
```

- [ ] **Step 2: Update the `closeWindow` doc comment**

The comment block directly above `closeWindow` (lines ~272–276) currently reads:

```js
// Close the window the X button is part of. Confirms first if the
// cluster has unsaved changes (so TOPIC_BEFORE_CLOSE listeners don't fire on
// a cancelled close), fires the topic, then delegates visuals. The
// dialog is async, so a dirty cluster defers the rest of the close
// until the user responds.
```

Append one sentence so it reads:

```js
// Close the window the X button is part of. Confirms first if the
// cluster has unsaved changes (so TOPIC_BEFORE_CLOSE listeners don't fire on
// a cancelled close), fires the topic, then delegates visuals. The
// dialog is async, so a dirty cluster defers the rest of the close
// until the user responds.
//
// Returns Promise<boolean>: true if the close proceeded, false if the
// user cancelled a prompt (or the window was mid-animation). The X
// button ignores the result; quitApp() awaits it to abort on cancel.
```

- [ ] **Step 3: Make every branch of `closeWindow` resolve a boolean**

Replace the body of `closeWindow` (lines ~277–309). Current:

```js
export function closeWindow(winOrChild) {
  const win = winOrChild.tagName === 'CB-WINDOW'
    ? winOrChild
    : winOrChild.closest('cb-window');
  if (!win || win.dataset.animating) return;
  // Closing a non-lead group member dismisses just THAT panel (e.g.
  // hiding Amp's Timeline without tearing down the whole cluster).
  // The data-user-closed flag survives subsequent cluster minimize /
  // restore cycles so the panel stays hidden until explicitly reopened.
  const isSubordinate = win.hasAttribute('group') && !win.hasAttribute('group-lead');
  const finish = () => {
    busEmit(TOPIC_BEFORE_CLOSE, win);
    // Apps can opt out of the default hide flow by setting _closeAction
    // at mount time (mountWindow's onClose option). Used by Amp where ×
    // means "quit", not "hide to tray".
    if (typeof win._closeAction === 'function') { win._closeAction(win); return; }
    if (isSubordinate) hideSingleWindow(win);
    else hideWindowGroup(win, { skipDirtyCheck: true });
  };
  // _closePrompt is authoritative when set — it represents the app's
  // own confirm-on-close (e.g. document windows asking "delete this
  // draft?"). Skip the generic dirty-cluster discard-changes prompt so
  // the user doesn't get asked twice for the same gesture.
  if (typeof win._closePrompt === 'function') {
    Promise.resolve(win._closePrompt(win)).then((ok) => { if (ok) finish(); });
    return;
  }
  if (clusterHasDirty(win)) {
    confirmDiscardChanges(win).then((ok) => { if (ok) finish(); });
    return;
  }
  finish();
}
```

Replace with (only the `return` points change — `finish` and the comments stay identical):

```js
export function closeWindow(winOrChild) {
  const win = winOrChild.tagName === 'CB-WINDOW'
    ? winOrChild
    : winOrChild.closest('cb-window');
  if (!win || win.dataset.animating) return Promise.resolve(false);
  // Closing a non-lead group member dismisses just THAT panel (e.g.
  // hiding Amp's Timeline without tearing down the whole cluster).
  // The data-user-closed flag survives subsequent cluster minimize /
  // restore cycles so the panel stays hidden until explicitly reopened.
  const isSubordinate = win.hasAttribute('group') && !win.hasAttribute('group-lead');
  const finish = () => {
    busEmit(TOPIC_BEFORE_CLOSE, win);
    // Apps can opt out of the default hide flow by setting _closeAction
    // at mount time (mountWindow's onClose option). Used by Amp where ×
    // means "quit", not "hide to tray".
    if (typeof win._closeAction === 'function') { win._closeAction(win); return; }
    if (isSubordinate) hideSingleWindow(win);
    else hideWindowGroup(win, { skipDirtyCheck: true });
  };
  // _closePrompt is authoritative when set — it represents the app's
  // own confirm-on-close (e.g. document windows asking "delete this
  // draft?"). Skip the generic dirty-cluster discard-changes prompt so
  // the user doesn't get asked twice for the same gesture.
  if (typeof win._closePrompt === 'function') {
    return Promise.resolve(win._closePrompt(win)).then((ok) => { if (ok) finish(); return !!ok; });
  }
  if (clusterHasDirty(win)) {
    return confirmDiscardChanges(win).then((ok) => { if (ok) finish(); return !!ok; });
  }
  finish();
  return Promise.resolve(true);
}
```

- [ ] **Step 4: Typecheck**

Run: `bunx tsc -p jsconfig.json`
Expected: no new errors referencing `js/window-actions.js`. (`closeWindow` callers that ignore the now-`Promise` return value are still valid.)

- [ ] **Step 5: Commit**

```bash
git add js/window-actions.js
git commit -m "feat(window-actions): closeWindow reports whether it closed; export SHOW_HIDE_MS"
```

---

## Task 2: `quitApp` routes through the close flow

**Files:**
- Modify: `js/app-registry.js` (line 217 import; lines 222–237 `ProcessRecord`; line 36–43 header comment; lines 440–453 `quitApp`; lines 505–519 `killApp`)

- [ ] **Step 1: Import `closeWindow` and `SHOW_HIDE_MS`**

Line 217 currently reads:

```js
import { TOPIC_WINDOW_CLOSED } from './window-actions.js';
```

Change it to:

```js
import { TOPIC_WINDOW_CLOSED, closeWindow, SHOW_HIDE_MS } from './window-actions.js';
```

(No import cycle: `window-actions.js` does not import from `app-registry.js`.)

- [ ] **Step 2: Declare the `_quitting` re-entrancy flag on `ProcessRecord`**

In the `ProcessRecord` constructor (lines ~222–237), after the line `this.teardowns = new Set();`, add:

```js
    this._quitting = false;  // guards quitApp re-entrancy (see quitApp)
```

This keeps checked-JS happy when `quitApp` reads/writes `rec._quitting`.

- [ ] **Step 3: Add the shared `teardownApp` helper**

This is the current `killApp` body, lifted into a private helper. Add it immediately above the `quitApp` function (just under the `// ── Quit / Kill ──` banner at line ~434):

```js
// Run the app's onQuit() flush (best-effort), tear down every tracked
// resource, stop a visual if applicable, and drop the record. Shared by
// killApp (forceful) and quitApp (after the close flow's prompts have
// all been confirmed).
function teardownApp(id) {
  const rec = processes.get(id);
  if (!rec) return;
  try { rec.instance?.onQuit?.(); }
  catch (e) { console.error('[registry] onQuit threw:', id, e); }
  sweepRecord(rec, id);
  if (VISUAL_KINDS.has(rec.entry?.kind)) {
    try { rec.instance?.stop?.(); }
    catch (e) { console.error('[registry] stop threw:', id, e); }
  }
  rec.instance = null;
  processes.delete(id);
  notifyProcessesChanged();
}
```

- [ ] **Step 4: Rewrite `quitApp`**

Replace the whole current `quitApp` (lines ~436–453, including its comment block):

```js
// Cooperative shutdown. Calls mod.onQuit() (best-effort), then in the
// next microtask checks the record: if the module released everything
// it held, drop the record. Otherwise leave it — the Monitor keeps
// showing the row, the user can retry Quit or escalate to Kill.
export function quitApp(id) {
  const rec = processes.get(id);
  if (!rec) return;
  try { rec.instance?.onQuit?.(); }
  catch (e) { console.error('[registry] onQuit threw:', id, e); }
  Promise.resolve().then(() => {
    const cur = processes.get(id);
    if (cur && !cur.isAlive()) {
      cur.instance = null;  // release for GC (module stays loaded)
      processes.delete(id);
    }
    notifyProcessesChanged();
  });
}
```

with:

```js
// Graceful, cancellable quit. Drives each of the app's window clusters
// through the real close flow (closeWindow) so per-window prompts —
// document "Delete this draft?", the dirty-cluster discard-changes
// dialog — fire and the user can cancel. The first cancelled close
// aborts the whole quit (nothing is torn down). Once every window has
// closed, teardownApp flushes onQuit() and sweeps the leftover footprint
// (tray icon, timers, listeners) and drops the record.
//
// _quitting guards re-entrancy: amp wires onClose: () => quitApp('amp'),
// so closeWindow → _closeAction → quitApp would loop forever otherwise.
// The inner call no-ops; the outer quit's teardownApp removes the window.
export async function quitApp(id) {
  const rec = processes.get(id);
  if (!rec || rec._quitting) return;
  rec._quitting = true;
  // Lead/ungrouped windows only — closeWindow handles cluster members.
  const leads = appWindows(id).filter(
    (w) => !w.hasAttribute('group') || w.hasAttribute('group-lead'),
  );
  for (const w of leads) {
    let closed = false;
    try { closed = await closeWindow(w); }
    catch (e) { console.error('[registry] quit close threw:', id, e); }
    if (!closed) { rec._quitting = false; return; }  // user cancelled → abort
  }
  // All windows closed. Defer the teardown by the close-flow fade so the
  // window finishes animating out before sweepRecord yanks it from the DOM.
  // (_quitting stays true through the defer; teardownApp drops the record.)
  setTimeout(() => teardownApp(id), SHOW_HIDE_MS);
}
```

- [ ] **Step 5: Route `killApp` through `teardownApp`**

Replace the whole current `killApp` (lines ~501–519, including its comment block):

```js
// Forceful shutdown. Best-effort mod.onQuit() to give the module a
// chance to flush state, then walk the record and tear down every
// tracked resource ourselves. Drop the record regardless of what the
// module did.
export function killApp(id) {
  const rec = processes.get(id);
  if (!rec) return;
  try { rec.instance?.onQuit?.(); }
  catch (e) { console.error('[registry] onQuit (during kill) threw:', id, e); }
  sweepRecord(rec, id);

  if (VISUAL_KINDS.has(rec.entry?.kind)) {
    try { rec.instance?.stop?.(); }
    catch (e) { console.error('[registry] stop threw:', id, e); }
  }
  rec.instance = null;
  processes.delete(id);
  notifyProcessesChanged();
}
```

with:

```js
// Forceful shutdown — no prompts, no cancel. Best-effort onQuit() then
// tear everything down regardless of what the module did. The escape
// hatch for a wedged app (Monitor's Kill button).
export function killApp(id) {
  teardownApp(id);
}
```

- [ ] **Step 6: Update the `onQuit` header comment**

The lifecycle-hook comment (lines ~36–43) currently reads:

```js
//     onQuit()           — lifecycle hook the registry calls during
//                          quitApp(id) / killApp(id) / maybeQuit(id) so
//                          the app can tear down its own state (close
//                          peer connections, stop audio, release caches,
//                          null out cached refs). Don't call it directly
//                          from app code — that bypasses the registry's
//                          DOM/tray sweep and leaks the window. Always
//                          go through quitApp(id) / killApp(id).
```

Replace with:

```js
//     onQuit()           — lifecycle hook the registry calls during
//                          quitApp(id) / killApp(id) / maybeQuit(id) to
//                          flush side effects the registry can't see:
//                          close peer connections, stop audio, release
//                          caches, null out cached refs. The registry
//                          owns window / tray / timer / listener teardown
//                          via sweepRecord — apps do NOT need to close
//                          their own windows here. Don't call onQuit
//                          directly from app code (it bypasses the sweep
//                          and the close-flow prompts); go through
//                          quitApp(id) (graceful, prompt-aware) or
//                          killApp(id) (forceful).
```

- [ ] **Step 7: Typecheck**

Run: `bunx tsc -p jsconfig.json`
Expected: clean (no new errors). In particular, no "Property '_quitting' does not exist" (Step 2 declared it) and no "closeWindow is not exported" (Task 1 exported the Promise form).

- [ ] **Step 8: Commit**

```bash
git add js/app-registry.js
git commit -m "fix(registry): quitApp closes windows via the prompt-aware close flow

quitApp now drives each window cluster through closeWindow (honoring
_closePrompt / discard-changes prompts, cancellable) then tears down the
leftover footprint via a shared teardownApp helper; killApp delegates to
the same helper. Fixes Quit leaving an orphaned window (butler tray Quit)
and the latent same-shape bug in every app whose onQuit doesn't self-close
its windows."
```

---

## Task 3: Verify in the browser

**Files:** none (verification only).

All checks run against Eric's already-running dev server in Playwright. **Ask Eric for the URL/port first.** Reload the page before each scenario so the edited modules load (the dev server sends `Cache-Control: no-store`).

- [ ] **Step 1: butler — the reported bug**

Launch B.U.T.L.E.R. Right-click its tray icon → **Quit**.
Expected: **both** the window and the tray icon disappear. Open the Start menu / Monitor and confirm butler is no longer listed as running. Relaunch butler → it opens fresh (greeting runs, no stale state), confirming the record was dropped and a new instance was created.

- [ ] **Step 2: Document app — prompt + cancel**

Open Page (or Text), create a new draft, and type something so it's dirty. Trigger the app's Quit (its title/document menu → Quit, or `quitApp` for that app).
Expected: the "Delete this draft?" prompt appears. Click **Cancel** → the app stays running with its window intact and unchanged. Quit again → **Delete** → the draft is trashed and the app tears down (window gone, not in Monitor).

- [ ] **Step 3: amp — no re-entrancy loop**

Launch Amp. Quit it via its menu Quit, and separately via the × button (amp's × means quit).
Expected: Amp tears down cleanly both ways. Watch the console — there must be **no** "Maximum call stack exceeded" / infinite loop (this is the `_quitting` guard working).

- [ ] **Step 4: Multi-window cancel aborts the whole quit**

Open two windows of one app where at least one can be made dirty (e.g. two Text drafts, one edited). Trigger Quit for that app.
Expected: closing reaches the dirty window's prompt; clicking **Cancel** aborts — the app remains running. (Windows closed before the cancelled one stay closed; that's expected.)

- [ ] **Step 5: Sharing teardown via TOPIC_BEFORE_CLOSE**

In a document app (Text or Paint), start a share session and open the share-info dialog. Quit the app.
Expected: the share-info dialog disappears together with the window — confirming `closeWindow` fired `TOPIC_BEFORE_CLOSE` on the quit path (a raw sweep would have orphaned the dialog).

- [ ] **Step 6: Final typecheck**

Run: `bunx tsc -p jsconfig.json`
Expected: clean.

---

## Self-review notes (for the implementer)

- **Spec coverage:** Task 1 = "closeWindow returns Promise<boolean>" + SHOW_HIDE_MS export. Task 2 = quitApp rewrite + teardownApp + killApp + amp guard + doc comment. Task 3 = the spec's five verification scenarios + tsc. No app files (per the spec's "No app files change").
- **Type consistency:** `teardownApp(id)` / `closeWindow(win) → Promise<boolean>` / `SHOW_HIDE_MS` / `rec._quitting` are named identically everywhere they appear above.
- **Watch item:** `closeWindow` returns `Promise.resolve(false)` for a mid-animation window, so quitApp would treat that as a cancel and abort. This is rare (you'd have to Quit during a window's open/close animation) and self-corrects on retry; acceptable, matches the × button doing nothing in that state.
