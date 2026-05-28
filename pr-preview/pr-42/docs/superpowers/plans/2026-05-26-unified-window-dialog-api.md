# Unified Window/Dialog API Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `mountWindow()` the single primitive for every floating frame in the OS — app windows, modal dialogs, sheets, and the Run launcher — so the titlebar/close chrome is built in exactly one place and `dialog.js` becomes a thin promise-returning wrapper over `mountWindow`.

**Architecture:** `mountWindow` gains two manifest flags — `modal: true` and `sheet: <parentWin>`. A modal window is hosted inside a native `<dialog>` (we keep the browser's top-layer stacking, `::backdrop`, focus trap, and Esc — the things the native element does correctly) with a `<cb-window>` *inside* it providing all chrome. A sheet window stays in `#content` and reuses the existing dim + rAF-geometry-sync + inert-parent behavior, now owned by `mountWindow` instead of `dialog.js`. Non-modal floats (Run) are plain `<cb-window>`s in `#content`. The dialog helpers (`alertDialog`/`confirmDialog`/`promptDialog`/`customDialog`) keep their exact public signatures and return contracts; internally they call `mountWindow` and wire button/Esc/Enter/backdrop resolution.

**Why host modals in a native `<dialog>` rather than hand-rolling backdrop + focus-trap:** the chosen end-state is "one primitive (cb-window)" for the *frame*. The native `<dialog>` is not a competing frame — it is a transparent, chrome-less modal *host* that contributes only modality (top-layer, focus trap, inert background, Esc). Re-implementing a correct focus trap + top-layer + background-inert by hand is the single biggest risk in this refactor and buys nothing the platform doesn't already give us. So: cb-window owns chrome; native `<dialog>` owns modality. This keeps the risky part on battle-tested browser code.

**Tech Stack:** Vanilla ES modules, custom elements (`cb-window`, `cb-titlebar`, `cb-close`), native `<dialog>`, no build step. **Verification is browser-based (Playwright/manual reload), not `bun test`** — this refactor is entirely DOM/visual, so each task's verification step drives the running app at `http://localhost:8080` (ask Eric for the port if it changed) and reproduces the behavior, per CLAUDE.md's "verify visually before reporting done."

---

## Current State (as of this plan)

- `dialog.js` already builds its titlebar from the shared `<cb-titlebar>` + `<cb-close>` elements (done in a prior change) and supports `buttons: false`. Its close routes through a `.cb-dialog` fallback added to the `cb-close` delegator in `cb-window.js`.
- `run-dialog.js` builds a hand-rolled `<div class="cb-dialog cb-run-dialog">` with the shared titlebar elements but its own positioning/animation/box. **Not** movable (a bespoke drag attempt was reverted).
- `cb-dialog.css` styles the box/body/buttons/sheet/mobile via `.cb-dialog*` selectors; the titlebar band + close glyph are inherited from `cb-window.css`.
- Butler's settings is a `customDialog({ parent, buttons:false })` sheet — must keep working through the whole refactor.
- `--z-modal: 800` token exists (between `--z-always-on-top: 700` and `--z-taskbar: 1000`).

## File Structure

- **`js/app-mount.js`** (modify) — add `modal` and `sheet` manifest handling. Delegates modal hosting + sheet attachment to a new module; keeps its existing geometry/registration/body logic for the non-modal path.
- **`js/window-manager/dialog-host.js`** (create) — owns the modal `<dialog>` host (create/showModal/teardown, `cancel`→dismiss, backdrop-click→dismiss) and the sheet attachment (dim + rAF geom sync + inert parent + close-with-parent). Single home for "the stuff that makes a window behave like a dialog." Pure DOM, no promise/business logic.
- **`js/dialog.js`** (rewrite internals, keep public API) — `openDialog` builds body + optional button row, calls `mountWindow({ modal|sheet, ... })`, wires resolution, returns the promise. `alertDialog`/`confirmDialog`/`promptDialog`/`customDialog` unchanged signatures.
- **`js/run-dialog.js`** (modify) — `openRunDialog` mounts a plain non-modal `cb-window` (utility, `noTaskButton`, `rememberGeom:false`), positioned bottom-left each open; keeps its input/suggestions/keyboard/outside-click logic. Movable + resets-to-default fall out of the window machinery.
- **`js/components/cb-window.js`** (modify) — revert the `.cb-dialog` fallback in the `cb-close` delegator (dialogs are now real cb-windows, so `closeWindow` + `_closeAction` handles them natively). Add `data-modal`/`data-sheet` attribute pass-through if needed for CSS.
- **`css/cb-dialog.css`** (modify) — retarget `.cb-dialog*` body/button/mobile rules to apply inside the mounted window; move sheet-dim styling alongside the host module's expectations. The dialog window keeps the `cb-dialog` class so existing body/button CSS still matches.
- **`css/cb-run-dialog.css`** (modify) — drop the box framing/animation that cb-window now provides; keep Run-body/suggestion/button styling; add bottom-left default + grab cursor on its titlebar.

---

## Task 1: Add `modal` host plumbing to mountWindow (no callers yet)

Stand up the modal host path behind the new manifest flag without touching `dialog.js`, so existing dialogs keep working while we build.

**Files:**
- Create: `js/window-manager/dialog-host.js`
- Modify: `js/app-mount.js` (manifest handling near the `#content` append, ~line 418-420)

- [ ] **Step 1: Create the modal host module**

`js/window-manager/dialog-host.js`:

```js
// Modal hosting for mountWindow. A modal window is a <cb-window> placed
// INSIDE a native <dialog> so the browser provides top-layer stacking,
// ::backdrop, the focus trap, and Esc — things we don't want to re-implement.
// cb-window still provides all chrome. This module is pure DOM: it knows
// nothing about promises or button semantics (that lives in dialog.js).

// hostModal(win, { onDismiss }) — wrap an already-built cb-window in a modal
// <dialog>, show it, and return a teardown fn. onDismiss fires for Esc /
// backdrop-click (the user-initiated cancel paths); the caller decides what
// value that resolves to and then calls teardown().
export function hostModal(win, { onDismiss } = {}) {
  const host = document.createElement('dialog');
  host.className = 'cb-modal-host';
  host.appendChild(win);
  document.body.appendChild(host);
  host.showModal();
  requestAnimationFrame(() => host.classList.add('open'));

  // Native Esc fires `cancel`; prevent the default close so our animated
  // teardown owns it, then route to onDismiss.
  const onCancel = (e) => { e.preventDefault(); onDismiss?.(); };
  host.addEventListener('cancel', onCancel);
  // Backdrop click: the click lands on the <dialog> itself (content is the
  // cb-window child), mirroring the old full-screen dialog behavior.
  const onDown = (e) => { if (e.target === host) onDismiss?.(); };
  host.addEventListener('mousedown', onDown);

  return function teardownModal() {
    host.removeEventListener('cancel', onCancel);
    host.removeEventListener('mousedown', onDown);
    host.classList.add('closing');
    setTimeout(() => {
      try { if (host.open) host.close(); } catch {}
      host.remove();
    }, 140);
  };
}
```

- [ ] **Step 2: Wire `modal` into mountWindow**

In `js/app-mount.js`, the body is built and the window is appended to `#content` around line 418-420 (`const host = document.getElementById('content'); host.appendChild(win);`). Add a modal branch so a `modal` window is hosted instead of appended to `#content`:

```js
// (top of file, with other imports)
import { hostModal } from './window-manager/dialog-host.js';

// ...where the window is appended to #content today:
if (manifest.modal) {
  // Modal: host inside a native <dialog>. cb-window provides chrome; the
  // host provides modality. teardown + dismiss wiring is attached to the
  // window so the close path (and the dialog helper) can reach it.
  win._modalTeardown = hostModal(win, { onDismiss: () => win._onModalDismiss?.() });
} else {
  const host = document.getElementById('content');
  if (!host) throw new Error('mountWindow: #content not found');
  host.appendChild(win);
}
```

Document the new options in the manifest comment block at the top of `app-mount.js` (the `//   modal — ...` / `//   sheet — ...` lines), matching the existing comment style.

- [ ] **Step 3: Add the modal host CSS**

In `css/cb-dialog.css`, add styling for the transparent host + its backdrop (reuse the existing `.cb-dialog`-backdrop fade values):

```css
/* Modal host — a chrome-less native <dialog> that only provides modality
   (top-layer, ::backdrop, focus trap, Esc). The cb-window child carries all
   chrome, so the host itself is just a transparent centering container. */
.cb-modal-host {
  margin: auto;
  padding: 0;
  border: 0;
  background: transparent;
  max-width: none;
  max-height: none;
  overflow: visible;
}
.cb-modal-host::backdrop {
  background: rgba(0, 0, 0, 0.35);
  opacity: 0;
  transition: opacity 120ms ease-out;
}
.cb-modal-host.open::backdrop    { opacity: 1; }
.cb-modal-host.closing::backdrop { opacity: 0; }
```

- [ ] **Step 4: Verify the modal host renders a real window (temporary smoke test)**

Reload the app, then in the browser console (or via Playwright `browser_evaluate`):

```js
const { mountWindow } = await import('/js/app-mount.js');
const win = await mountWindow({
  app: 'dialog', title: 'Modal Smoke Test', utility: true,
  noMinimize: true, noMaximize: true, noResize: true, modal: true,
  width: 320, height: 160,
  body: () => { const d = document.createElement('div'); d.textContent = 'hello modal'; d.style.padding = '20px'; return d; },
});
```

Expected: a centered window with the standard titlebar (close on left) sits above the desktop on a dimmed backdrop; the desktop behind is non-interactive; pressing Esc fires `cancel` (it won't auto-close yet — `_onModalDismiss` is unset, that's Task 2). Confirm `document.querySelector('.cb-modal-host cb-window')` exists. Then `win._modalTeardown()` removes it cleanly.

- [ ] **Step 5: Commit**

```bash
git add js/window-manager/dialog-host.js js/app-mount.js css/cb-dialog.css
git commit -m "feat(windows): modal hosting mode for mountWindow"
```

---

## Task 2: Migrate `openDialog`'s modal path onto mountWindow

Rewrite the full-screen (parentless) branch of `openDialog` to mount a modal cb-window, keeping the public API and return contract identical. Sheets still use the OLD path in this task (migrated in Task 3) so we can verify the two halves independently.

**Files:**
- Modify: `js/dialog.js`
- Modify: `js/components/cb-window.js` (revert the `.cb-dialog` cb-close fallback)
- Modify: `css/cb-dialog.css` (retarget body/button rules to the mounted window)

- [ ] **Step 1: Rewrite the modal branch of `openDialog`**

Replace the modal (`else`) branch in `openDialog` so it builds the body + button row (existing logic, unchanged), then mounts a modal window. The window carries the `cb-dialog` class so existing `.cb-dialog-body` / `.cb-dialog-buttons` / `.cb-dialog-btn` CSS still applies. The titlebar/close come from cb-window — delete the manual `cb-titlebar`/`cb-close` construction. Resolution wiring:

```js
// Build content (message/body + optional buttons) into a fragment.
const content = document.createElement('div');
content.className = 'cb-dialog-content';
const bodyEl = document.createElement('div');
bodyEl.className = 'cb-dialog-body';
if (bodyNode) bodyEl.appendChild(bodyNode); else bodyEl.textContent = message || '';
content.appendChild(bodyEl);
let ok = null;
if (buttons) { /* …existing cancel/ok button-row build, append to content… */ }

const win = await mountWindow({
  app: 'dialog', title: title || defaultTitle, classNames: 'cb-dialog',
  utility: true, noMinimize: true, noMaximize: true, noResize: true,
  noTaskButton: true, modal: true, body: content,
});
const resolveWith = (v) => { win._modalTeardown?.(); resolve(v); };
win._onModalDismiss = () => resolveWith(cancelValue);   // Esc / backdrop
win._closeAction = () => resolveWith(cancelValue);        // titlebar ×
// button click handlers call resolveWith(okValue|false)
// Enter handler: pushHandler('cb-dialog', e => { if (e.key==='Enter'){ resolveWith(okValue); return true } })
requestAnimationFrame(() => (ok || win).focus?.());
```

**Note:** `mountWindow` needs to accept a `classNames` (extra classes) option, and `body` must support a single Node — confirm/add both. If `classNames` doesn't exist, add it in `app-mount.js` (`if (manifest.classNames) win.classList.add(...manifest.classNames.split(' '))`). Keep the per-target concurrency (`screenDialog`) bookkeeping.

- [ ] **Step 2: Revert the `.cb-dialog` fallback in the cb-close delegator**

In `js/components/cb-window.js`, the `cb-close` delegator no longer needs the dialog fallback — a modal dialog is a real cb-window, so `closeWindow` runs and hits `_closeAction`. Restore:

```js
delegator('cb-close', (win) => closeWindow(win));
// (drop the dialogFallback option + the .cb-dialog closest() branch)
```

- [ ] **Step 3: Retarget the dialog body/button CSS**

In `css/cb-dialog.css`, the body/button rules currently assume a `.cb-dialog` box that directly contains `.cb-dialog-titlebar`. Now the chrome is the cb-window's and content lives in `cb-body`. Update selectors so `.cb-dialog-body`, `.cb-dialog-buttons`, `.cb-dialog-btn` still match inside `cb-window.cb-dialog cb-body`. The standalone `.cb-dialog { ... }` box rule (border, min/max-width, scanline) is now provided by cb-window chrome — delete it or scope width to `cb-window.cb-dialog`. Keep the mobile full-screen rules but retarget to `html.mobile cb-window.cb-dialog`.

- [ ] **Step 4: Verify alert/confirm/prompt (the common dialogs)**

Reload. In the browser:

```js
const d = await import('/js/dialog.js');
await d.alertDialog('Disk almost full.', { title: 'Warning' });   // OK / Esc / × all dismiss
const ok = await d.confirmDialog('Discard changes?');             // OK→true, Cancel/Esc/×/backdrop→false
const name = await d.promptDialog('New name:', { defaultValue: 'untitled' }); // Enter→string, Esc→null
```

Expected for each: centered window, dim backdrop, standard titlebar with close on the LEFT, correct button set, desktop behind inert. Verify return values match the contract above. Verify a real flow: open Filer, delete a file → the confirm prompt appears and works.

- [ ] **Step 5: Commit**

```bash
git add js/dialog.js js/components/cb-window.js css/cb-dialog.css
git commit -m "refactor(dialog): modal dialogs are mountWindow modal windows"
```

---

## Task 3: Move sheet attachment into mountWindow + migrate the sheet path

Move the sheet dim/geom-sync/inert/close-with-parent logic out of `dialog.js` into `dialog-host.js`, exposed via `mountWindow({ sheet: parentWin })`. Then point `openDialog`'s sheet branch at it.

**Files:**
- Modify: `js/window-manager/dialog-host.js` (add `attachSheet`)
- Modify: `js/app-mount.js` (handle `sheet`)
- Modify: `js/dialog.js` (sheet branch → mountWindow)
- Modify: `css/cb-dialog.css` (sheet positioning targets the mounted window)

- [ ] **Step 1: Add `attachSheet` to the host module**

Port the existing sheet body from `dialog.js` (the dim element, the `syncGeom` rAF loop anchoring the window centered on the parent's top edge with viewport clamping, the `inert` on the parent's `cb-body`, and the MutationObserver that dismisses when the parent leaves the DOM) into `attachSheet(win, parentWin, { onDismiss })` returning a teardown fn. The window is the cb-window (not a `<dialog>`); position it in `#content` exactly as the current sheet does.

- [ ] **Step 2: Wire `sheet` into mountWindow**

In `js/app-mount.js`, extend the append branch from Task 1:

```js
if (manifest.modal) {
  win._modalTeardown = hostModal(win, { onDismiss: () => win._onModalDismiss?.() });
} else {
  document.getElementById('content').appendChild(win);
  if (manifest.sheet) {
    win._sheetTeardown = attachSheet(win, manifest.sheet, { onDismiss: () => win._onModalDismiss?.() });
  }
}
```

(`_onModalDismiss` is reused as the generic "user dismissed" hook for both modal and sheet.)

- [ ] **Step 3: Rewrite `openDialog`'s sheet branch**

Replace the sheet branch to mount a sheet window instead of building a `<dialog>` + dim by hand. Same resolution wiring as Task 2 but `sheet: parentWin` instead of `modal: true`, and `_closeAction`/`_onModalDismiss`/`_sheetTeardown` instead of `_modalTeardown`. The per-parent concurrency (`parentWin._cbSheet`) bookkeeping stays in `dialog.js`.

- [ ] **Step 4: Retarget sheet CSS**

In `css/cb-dialog.css`, the `.cb-dialog.cb-dialog-sheet` positioning rules now apply to the mounted `cb-window.cb-dialog` (the sheet window). Update selectors; the dim (`.cb-dialog-sheet-dim`) stays as-is.

- [ ] **Step 5: Verify the Butler sheet + share-info dialog**

Reload. Launch Butler → right-click → Settings… → confirm the sheet drops from the Butler titlebar, is attached/follows the window, dims the chat (inert), close-on-left dismisses, each control auto-applies. Then a share flow (Text or Paint → Share) → the `makeShareInfo` sheet attaches to the doc window and closes with it.

- [ ] **Step 6: Commit**

```bash
git add js/window-manager/dialog-host.js js/app-mount.js js/dialog.js css/cb-dialog.css
git commit -m "refactor(dialog): sheets are mountWindow sheet windows"
```

---

## Task 4: Convert the Run dialog to a plain (non-modal) cb-window

Run is non-modal — no backdrop. It becomes a plain floating `cb-window`, giving movability + reset-to-default for free; keep its input/suggestions/keyboard/outside-click logic.

**Files:**
- Modify: `js/run-dialog.js`
- Modify: `css/cb-run-dialog.css`

- [ ] **Step 1: Mount Run as a cb-window**

In `openRunDialog`, replace the hand-built `<div class="cb-dialog cb-run-dialog">` + manual `cb-titlebar`/`cb-close` with:

```js
activeWin = await mountWindow({
  app: 'run', title: 'Run', classNames: 'cb-run-dialog',
  utility: true, noMinimize: true, noMaximize: true, noResize: true,
  noTaskButton: true, rememberGeom: false, width: 360,
  body: buildRunBody(),                 // input + hint + error + buttons
  onClose: () => close(),               // × → our teardown (key handler, popup, outside listener)
});
positionBottomLeft(activeWin);          // left:16, top: viewport - height - 56, each open
```

`buildRunBody()` returns the existing `.cb-run-body` + `.cb-dialog-buttons` content (no titlebar — cb-window stamps it). Keep `activeWin` as the single-instance guard (replaces `activeBox`); on reopen with an existing instance, focus the input. `positionBottomLeft` sets `win.style.left/top` after mount; because `rememberGeom:false` and the window is freshly mounted each open, it always lands bottom-left → "resets to default" is automatic. Dragging works because it's a real cb-window titlebar.

- [ ] **Step 2: Trim the Run CSS**

In `css/cb-run-dialog.css`, delete the box framing + scale animation (`position/transform/opacity/transition` on `.cb-run-dialog`) now provided by cb-window; keep `.cb-run-body`, `.cb-run-input`, `.cb-run-hint`, `.cb-run-error`, suggestion popup, and `.cb-run-browse` rules. The grab cursor is the cb-window titlebar default — no override needed (unlike modal/sheet, a plain window's titlebar IS a drag handle).

- [ ] **Step 3: Verify Run (movable + resets + all behaviors)**

Reload. Press F2 (and Start → Run…): dialog opens bottom-left. Drag it by the titlebar to the center → it moves. Close (Esc / × / outside-click) and reopen → back at bottom-left. Type an app name → suggestions popup appears above the input and tracks the box; Enter launches. Type a `/path` → path suggestions. Browse… round-trips through the picker and repopulates. Outside-click closes.

- [ ] **Step 4: Commit**

```bash
git add js/run-dialog.js css/cb-run-dialog.css
git commit -m "refactor(run): Run launcher is a mountWindow window (movable, resets on open)"
```

---

## Task 5: Cleanup + full regression sweep

Remove now-dead code and confirm the whole dialog/window surface still works.

**Files:**
- Modify: `js/dialog.js`, `css/cb-dialog.css` (delete dead helpers/selectors)
- Modify: `js/app-mount.js` (manifest doc comment final pass)

- [ ] **Step 1: Delete dead code**

Remove any leftover `<dialog>`-building code, the old `screenDialog`/sheet DOM construction that's been replaced, unused `closeBtn`/`.cb-dialog-titlebar`/`.cb-dialog-close` references, and the `cb-dialog-buttonless` class if no longer referenced (the close shows on all dialog windows now). Grep to confirm zero references before deleting:

```bash
grep -rn "cb-dialog-titlebar\|cb-dialog-close\|cb-dialog-buttonless\|screenDialog" js/ css/
```

- [ ] **Step 2: Typecheck**

Run: `bunx tsc -p jsconfig.json 2>&1 | grep -vE "vendor/"`
Expected: no NEW errors in `js/dialog.js`, `js/run-dialog.js`, `js/app-mount.js`, `js/window-manager/dialog-host.js`, `js/components/cb-window.js` (pre-existing cb-select/web-llm noise is acceptable).

- [ ] **Step 3: Full browser regression sweep**

Reload and exercise every dialog/window path:
- `alertDialog` / `confirmDialog` / `promptDialog` (return values correct).
- File picker (`pickPath`) — opens modal, OK/Cancel, double-click navigate, save mode.
- Run dialog (movable, resets, suggestions, Browse).
- Butler settings sheet (attached, auto-apply, close-left).
- Share-info sheet (attaches to doc window, closes with it).
- Document close prompt ("Delete this draft?") still fires via `_closePrompt`.
- A dialog opened from inside a maximized window stacks above it.
- Mobile (`html.mobile` via devtools): dialogs full-screen with a tappable close; Run usable.

- [ ] **Step 4: Confirm chrome is built in exactly one place**

```bash
grep -rn "createElement('cb-titlebar')\|createElement('cb-close')" js/ | grep -v "components/cb-window.js"
```
Expected: **zero results** (boot-session.js uses its own `.boot-panel-titlebar`, which is intentionally separate pre-desktop chrome and not in scope). This is the proof the goal is met: only `cb-window.js` constructs window chrome.

- [ ] **Step 5: Commit**

```bash
git add js/dialog.js css/cb-dialog.css js/app-mount.js
git commit -m "refactor(windows): remove dead dialog chrome; one window primitive"
```

---

## Risks & Mitigations

- **Focus trap / top-layer (highest risk):** mitigated by hosting modals in a native `<dialog>` (Task 1) instead of hand-rolling — the browser keeps doing what it already does well.
- **CSS regression across many dialogs:** mitigated by keeping the `cb-dialog` class on the mounted window so existing `.cb-dialog-body/-buttons/-btn` rules keep matching; only the box-frame and titlebar selectors are retargeted/removed.
- **Public API drift:** the four dialog helpers keep identical signatures + return contracts; every call site is untouched. Verified by the Task 5 sweep, not by changing callers.
- **Intermediate breakage:** modal (Task 2) and sheet (Task 3) are migrated separately, each behind the unchanged public API, so the app is shippable between tasks.
- **`mountWindow` async vs. dialogs:** `openDialog` is already `async`-friendly (returns a Promise built around `mountWindow`'s await); confirm no caller depends on the dialog DOM existing synchronously after the call returns.

## Self-Review Notes

- Spec coverage: one-primitive goal → Tasks 1-4 route windows/modals/sheets/Run through `mountWindow`; Task 5 Step 4 proves single-source chrome. Movable+reset Run → Task 4. Consistent API → dialog helpers unchanged, `mountWindow` gains `modal`/`sheet`.
- Type consistency: hooks named consistently — `_modalTeardown`, `_sheetTeardown`, `_onModalDismiss` (generic dismiss), `_closeAction` (titlebar ×). `classNames` + single-Node `body` confirmed/added in Task 2 Step 1.
- Open verification dependency: Task 1's smoke test is temporary scaffolding; removed implicitly once Task 2 wires real dismissal.
