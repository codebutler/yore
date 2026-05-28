# macOS-style Sheet Dialogs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Change system modal dialogs so that, when opened from a window, they attach as a macOS-style sheet that dims and blocks ONLY that parent window (other windows stay interactive). Dialogs opened with no parent window fall back to a full-screen modal.

**Architecture:** Rebuild `js/dialog.js` on the native `<dialog>` element. Parentless dialogs use `dialog.showModal()` (top layer, native `::backdrop`, Escape, focus-trap). Parented dialogs use `dialog.show()` mounted inside the parent `cb-window` (as a sibling of `<cb-body>`), with `inert` set on the parent's `<cb-body>` for true window-modal blocking; other windows are untouched. Concurrency is per-window: each window holds at most one sheet (tracked on `win._cbSheet`), plus one global full-screen slot.

**Tech Stack:** Vanilla ES modules, native `<dialog>` element, `inert` attribute, the existing keyboard broker (`js/keyboard.js`), the window-manager active-stack. No build, no test framework — verification is `bunx tsc -p jsconfig.json` + live Playwright against the worktree dev server on **http://localhost:8090**.

**Worktree:** `/Users/eric/Code/pc/.worktrees/sheet-dialogs` (branch `sheet-dialogs`), dev server already running on :8090.

**Design decisions (settled with the user):**
- Visual model: **attached sheet** (slides down from under the parent's titlebar, clipped to the window's body, dim over the body only).
- Modality: **window-modal** — only the parent window is blocked; other windows stay clickable/focusable.
- Parentless dialogs: **full-screen fallback** (today's centered modal, via native `showModal()`).
- Concurrency: **one sheet per window** (plus one full-screen slot).
- Modern APIs: native `<dialog>` for both modes; `inert` for the window-modal block.

---

## File structure

| File | Responsibility | Change |
|---|---|---|
| `js/window-manager/index.js` | `activeWindow()` getter — resolves a sheet's parent | **DONE** (already added) |
| `js/dialog.js` | The whole dialog system — parent resolution, sheet vs full-screen, per-window state, keyboard, teardown, window-close cleanup | Rewrite `openDialog` + `teardown`; public API (`alertDialog`/`confirmDialog`/`customDialog`/`promptDialog`) keeps its signatures, gains an optional `parent` opt |
| `css/cb-dialog.css` | Native `<dialog>` styling, `::backdrop`, sheet layout + slide animation + dim | Rework |

Public API signatures are unchanged except every entry point gains an optional `parent` field in its opts object (defaulting to `activeWindow()`); ~30 existing call sites need no edits.

---

## Task 1: `activeWindow()` getter — ALREADY DONE

**Files:**
- Modify: `js/window-manager/index.js` (after `removeFromActiveStack`)

This was implemented before the plan was written. Verify it's present and correct.

- [ ] **Step 1: Confirm the getter exists.**

Run from the worktree root:
```
grep -n "export function activeWindow" js/window-manager/index.js
```
Expected: one match. The function body walks `activeStack` top-down and returns the first connected, non-`sticky`, non-`minimized` window, else `null`:

```js
export function activeWindow() {
  for (let i = activeStack.length - 1; i >= 0; i--) {
    const w = activeStack[i];
    if (!document.body.contains(w)) continue;
    if (w.hasAttribute('sticky')) continue;
    if (w.classList.contains('minimized')) continue;
    return w;
  }
  return null;
}
```

- [ ] **Step 2: Type-check.**

Run (Bash, `dangerouslyDisableSandbox: true`):
```
bunx tsc -p jsconfig.json 2>&1 | grep -E "window-manager"
```
Expected: empty.

- [ ] **Step 3: Commit (if not already committed).**

```
git add js/window-manager/index.js
git commit -m "feat(window-manager): add activeWindow() getter for sheet parenting"
```

---

## Task 2: Convert the full-screen path to a native `<dialog>`

**Files:**
- Modify: `js/dialog.js` (rewrite `openDialog` + `teardown`, keep the public wrappers)
- Modify: `css/cb-dialog.css` (native `<dialog>` reset + `::backdrop`)

This task keeps behavior identical to today (centered full-screen modal) but re-bases it on `<dialog>.showModal()`. No sheets yet — `openDialog` ignores any parent and always goes full-screen. This isolates the native-dialog migration from the sheet logic so it can be verified on its own.

- [ ] **Step 1: Rewrite the top of `js/dialog.js` — state + teardown for native dialogs.**

Replace the module-state block and `teardown` (current lines ~14–30) with:

```js
import { pushHandler } from './keyboard.js';
import { activeWindow } from './window-manager/index.js';

// The single full-screen (parentless) dialog slot. Sheet dialogs are
// tracked per-window on win._cbSheet (Task 3). Each entry:
//   { dialog: HTMLDialogElement, reject: () => void, offKeys: () => void,
//     parent: HTMLElement | null, observer: MutationObserver | null }
/** @type {any} */
let screenDialog = null;

// Tear a dialog record down: stop key handling, animate out, remove the
// <dialog> node, then resolve the caller's promise.
function teardownRecord(rec, result, resolve) {
  if (!rec) { resolve(result); return; }
  rec.offKeys?.();
  rec.observer?.disconnect();
  if (rec.parent) {
    // Sheet: un-block the parent window (Task 3 sets inert on cb-body).
    const body = rec.parent.querySelector('cb-body');
    if (body) body.inert = false;
    if (rec.parent._cbSheet === rec) rec.parent._cbSheet = null;
  } else if (screenDialog === rec) {
    screenDialog = null;
  }
  const dlg = rec.dialog;
  dlg.classList.add('closing');
  setTimeout(() => {
    try { if (dlg.open) dlg.close(); } catch {}
    dlg.remove();
  }, 140);
  resolve(result);
}
```

- [ ] **Step 2: Rewrite `openDialog` with the full-screen path only.**

Replace the current `openDialog` function body with:

```js
/**
 * @param {{ title?: any, message?: any, body?: any, okLabel?: any,
 *           cancelLabel?: any, mode?: any, parent?: any }} opts
 */
function openDialog({ title, message, body: bodyNode, okLabel, cancelLabel, mode, parent }) {
  return new Promise((resolve) => {
    const cancelValue = (mode === 'confirm' || mode === 'custom') ? false : undefined;
    const okValue     = (mode === 'confirm' || mode === 'custom') ? true  : undefined;

    // Full-screen only in this task; Task 3 adds sheet resolution here.
    if (screenDialog) screenDialog.reject();

    const dlg = document.createElement('dialog');
    dlg.className = 'cb-dialog';

    const tb = document.createElement('div');
    tb.className = 'cb-dialog-titlebar';
    const defaultTitle = mode === 'confirm' ? 'Confirm' : mode === 'custom' ? '' : 'Alert';
    const tbTitle = document.createElement('span');
    tbTitle.className = 'cb-title';
    tbTitle.textContent = title || defaultTitle;
    tb.appendChild(tbTitle);
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'cb-dialog-close';
    closeBtn.setAttribute('aria-label', 'Close');
    tb.appendChild(closeBtn);
    dlg.appendChild(tb);

    const body = document.createElement('div');
    body.className = 'cb-dialog-body';
    if (bodyNode) body.appendChild(bodyNode);
    else          body.textContent = message || '';
    dlg.appendChild(body);

    const btns = document.createElement('div');
    btns.className = 'cb-actions cb-dialog-buttons';
    if (mode === 'confirm' || mode === 'custom') {
      const cancel = document.createElement('button');
      cancel.className = 'cb-dialog-btn';
      cancel.textContent = cancelLabel || 'Cancel';
      cancel.addEventListener('click', () => teardownRecord(rec, false, resolve));
      btns.appendChild(cancel);
    }
    const ok = document.createElement('button');
    ok.className = 'cb-dialog-btn primary';
    ok.textContent = okLabel || 'OK';
    ok.addEventListener('click', () => teardownRecord(rec, okValue, resolve));
    btns.appendChild(ok);
    dlg.appendChild(btns);

    /** @type {any} */
    const rec = { dialog: dlg, parent: null, observer: null, offKeys: null,
                  reject: () => teardownRecord(rec, cancelValue, resolve) };

    closeBtn.addEventListener('click', () => teardownRecord(rec, cancelValue, resolve));

    // Full-screen modal: native top layer + ::backdrop + focus trap.
    screenDialog = rec;
    document.body.appendChild(dlg);
    dlg.showModal();
    requestAnimationFrame(() => { dlg.classList.add('open'); ok.focus(); });

    // Backdrop click cancels (the click lands on the <dialog> element
    // itself, since the content is inside child elements).
    dlg.addEventListener('mousedown', (e) => {
      if (e.target === dlg) teardownRecord(rec, cancelValue, resolve);
    });

    // ESC: native <dialog> fires `cancel`. Prevent the default close so
    // our animated teardown owns it. Enter accepts (keydown on dialog).
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      teardownRecord(rec, cancelValue, resolve);
    });
    rec.offKeys = (() => {
      const onKey = (e) => {
        if (e.key === 'Enter') { e.preventDefault(); teardownRecord(rec, okValue, resolve); }
      };
      dlg.addEventListener('keydown', onKey);
      return () => dlg.removeEventListener('keydown', onKey);
    })();
  });
}
```

Note: the full-screen path no longer uses the keyboard broker for Escape (native `cancel` handles it) — only a local `keydown` for Enter. This is intentional: `showModal()` makes the page inert and focuses the dialog, so a dialog-scoped listener is sufficient and avoids the broker firing while the native modal owns input.

- [ ] **Step 3: Native `<dialog>` CSS reset + `::backdrop` in `css/cb-dialog.css`.**

The native `<dialog>` ships UA styles (centering, `border`, `padding`, `inset: auto`, `display:none` when closed). Replace the top of `css/cb-dialog.css` (the `.cb-dialog-backdrop` + `.cb-dialog` blocks, lines ~5–35) with:

```css
/* System dialogs. Parentless dialogs are native <dialog>.showModal()
   modals (top layer + ::backdrop); window-parented dialogs are sheets
   (Task 3). Shares cb-window's chrome vocabulary (VT323, accent borders,
   scanline texture). */

/* The native <dialog> element — reset UA chrome, keep it display:flex
   column when open. Closed dialogs are display:none via the UA sheet. */
.cb-dialog {
  margin: 0;
  padding: 0;
  border: 1px solid rgb(var(--c-accent) / 0.6);
  min-width: 280px;
  max-width: 440px;
  max-height: calc(100vh - 32px);
  background: var(--bg-window);
  box-shadow: 2px 2px 0 rgb(var(--c-accent) / 0.2);
  font-family: 'VT323', monospace;
  color: rgb(var(--c-fg) / 0.95);
  background-image: repeating-linear-gradient(
    0deg,
    transparent 0px, transparent 1px,
    rgb(var(--c-accent) / 0.03) 1px, rgb(var(--c-accent) / 0.03) 2px
  );
  overflow: hidden;
}
.cb-dialog[open] {
  display: flex;
  flex-direction: column;
}
/* Entry/exit transition. showModal() centers via the UA; we add the
   scale pop on top. */
.cb-dialog {
  transform: scale(0.96);
  opacity: 0;
  transition: transform 120ms ease-out, opacity 120ms ease-out;
}
.cb-dialog.open    { transform: scale(1); opacity: 1; }
.cb-dialog.closing { transform: scale(0.96); opacity: 0; }

/* Full-viewport dim for the native modal backdrop. */
.cb-dialog::backdrop {
  background: rgba(0, 0, 0, 0.35);
}
```

- [ ] **Step 4: Type-check.**

```
bunx tsc -p jsconfig.json 2>&1 | grep -E "dialog"
```
Expected: empty. (`HTMLElement.inert` and `dialog.showModal` are in the standard lib types.)

- [ ] **Step 5: Live verification (full-screen path).**

In the browser at **http://localhost:8090**, via Playwright `browser_evaluate`:
```js
const { confirmDialog } = await import('/js/dialog.js');
confirmDialog('Discard changes?', { title: 'Confirm' });
```
Confirm: the dialog appears centered with a dimmed full-screen backdrop; Escape cancels (resolves false); Enter / OK resolves true; the X and backdrop-click cancel. Also test `alertDialog('Hello')` and `promptDialog('Name:')`. Check `browser_console_messages` (level error) is empty.

- [ ] **Step 6: Commit.**

```
git add js/dialog.js css/cb-dialog.css
git commit -m "refactor(dialog): rebuild full-screen dialogs on native <dialog> showModal"
```

---

## Task 3: Sheet mode — attach to the active window, window-modal via inert

**Files:**
- Modify: `js/dialog.js` (parent resolution + sheet branch in `openDialog`)
- Modify: `css/cb-dialog.css` (sheet host, dim, slide animation)

- [ ] **Step 1: Add the sheet host import + helper to `js/dialog.js`.**

`activeWindow` is already imported (Task 2 step 1). Add this helper above `openDialog`:

```js
// Mount a sheet <dialog> inside the parent window: a host that overlays
// the body region (below the titlebar), a dim layer, and the dialog on
// top sliding down. The host is a SIBLING of <cb-body> so setting inert
// on cb-body doesn't also inert the sheet. Returns the host element.
function mountSheetHost(parent, dlg) {
  const host = document.createElement('div');
  host.className = 'cb-dialog-sheet-host';
  const titlebar = /** @type {HTMLElement | null} */ (parent.querySelector('cb-titlebar'));
  // Overlay the area below the titlebar. Measured at open; the host is
  // absolutely positioned within the (position:absolute) cb-window.
  host.style.top = (titlebar ? titlebar.offsetHeight : 0) + 'px';
  const dim = document.createElement('div');
  dim.className = 'cb-dialog-sheet-dim';
  host.appendChild(dim);
  host.appendChild(dlg);
  parent.appendChild(host);
  return host;
}
```

- [ ] **Step 2: Add the sheet branch to `openDialog`.**

In `openDialog`, replace the full-screen-only block:

```js
    // Full-screen only in this task; Task 3 adds sheet resolution here.
    if (screenDialog) screenDialog.reject();
```

with parent resolution that branches between sheet and full-screen:

```js
    // Resolve the parent window: explicit opt, else the active window.
    // A connected cb-window → sheet; otherwise full-screen fallback.
    let parentWin = parent || activeWindow();
    if (parentWin && (parentWin.tagName !== 'CB-WINDOW' || !document.body.contains(parentWin))) {
      parentWin = null;
    }
    if (parentWin) {
      // One sheet per window: replace any existing sheet on this parent.
      if (parentWin._cbSheet) parentWin._cbSheet.reject();
    } else {
      if (screenDialog) screenDialog.reject();
    }
```

Then, where Task 2 mounts the dialog full-screen (the `screenDialog = rec; document.body.appendChild...` block through the end), replace it with a branch:

```js
    if (parentWin) {
      // ── Sheet mode ──────────────────────────────────────────────────
      rec.parent = parentWin;
      parentWin._cbSheet = rec;
      mountSheetHost(parentWin, dlg);
      // Block the parent window's content (window-modal). Other windows
      // are untouched, so they stay interactive.
      const cbBody = parentWin.querySelector('cb-body');
      if (cbBody) cbBody.inert = true;
      dlg.show(); // non-modal: stays in the window's stacking context
      requestAnimationFrame(() => { dlg.classList.add('open'); ok.focus(); });

      // Keyboard via the broker, gated to when the parent window is the
      // active one (window-modal: keys only act on the focused window's
      // sheet). Pushed last → top of the broker stack.
      const off = pushHandler('cb-sheet', (e) => {
        if (!parentWin.classList.contains('active')) return false;
        if (e.key === 'Escape') { teardownRecord(rec, cancelValue, resolve); return true; }
        if (e.key === 'Enter')  { teardownRecord(rec, okValue, resolve);     return true; }
        return false;
      });
      rec.offKeys = off;

      // If the parent window is removed (closed) while the sheet is open,
      // resolve as cancelled so the awaiting caller doesn't hang.
      const obs = new MutationObserver(() => {
        if (!document.body.contains(parentWin)) teardownRecord(rec, cancelValue, resolve);
      });
      obs.observe(document.body, { childList: true, subtree: true });
      rec.observer = obs;
    } else {
      // ── Full-screen modal ───────────────────────────────────────────
      screenDialog = rec;
      document.body.appendChild(dlg);
      dlg.showModal();
      requestAnimationFrame(() => { dlg.classList.add('open'); ok.focus(); });
      dlg.addEventListener('mousedown', (e) => {
        if (e.target === dlg) teardownRecord(rec, cancelValue, resolve);
      });
      dlg.addEventListener('cancel', (e) => {
        e.preventDefault();
        teardownRecord(rec, cancelValue, resolve);
      });
      const onKey = (e) => {
        if (e.key === 'Enter') { e.preventDefault(); teardownRecord(rec, okValue, resolve); }
      };
      dlg.addEventListener('keydown', onKey);
      rec.offKeys = () => dlg.removeEventListener('keydown', onKey);
    }
```

(Remove the old single full-screen mount block from Task 2 — it's now the `else` branch above.)

- [ ] **Step 3: Thread the `parent` opt through the public wrappers.**

The wrappers already spread `...opts` into `openDialog`, so `parent` flows through automatically for `alertDialog`/`confirmDialog`/`customDialog`. Verify `customDialog` forwards it — update its destructuring:

```js
export function customDialog({ title, body, okLabel, cancelLabel, parent } = {}) {
  return openDialog({ title, body, okLabel, cancelLabel, parent, mode: 'custom' });
}
```

`promptDialog` calls `customDialog` — add `parent: opts.parent` to that call so prompts can be parented too:

```js
  const ok = await customDialog({
    title: opts.title, body,
    okLabel: opts.okLabel, cancelLabel: opts.cancelLabel,
    parent: opts.parent,
  });
```

- [ ] **Step 4: Sheet CSS in `css/cb-dialog.css`.**

Append (after the `::backdrop` block from Task 2):

```css
/* ── Sheet mode ──────────────────────────────────────────────────────
   Host overlays the parent window's body region (top set inline to the
   titlebar height). Clips the sheet so it slides out from under the
   titlebar. Lives inside the cb-window, so it moves/resizes/raises with
   it for free. */
.cb-dialog-sheet-host {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  /* top is set inline (titlebar height) */
  z-index: 5;
  overflow: hidden;
  display: flex;
  justify-content: center;
  align-items: flex-start;
  pointer-events: auto;
}
/* Dim only the parent body. inert does the real blocking; this is the
   visual cue. Fades in with the sheet. */
.cb-dialog-sheet-dim {
  position: absolute;
  inset: 0;
  background: rgb(var(--c-fg) / 0.18);
  opacity: 0;
  transition: opacity 140ms ease-out;
}
.cb-dialog-sheet-host:has(.cb-dialog.open) .cb-dialog-sheet-dim { opacity: 1; }

/* A sheet <dialog> is a normal-flow element (show(), not showModal()), so
   it carries no ::backdrop and isn't centered by the UA. Position it at
   the top of the host, slide down. */
.cb-dialog-sheet-host .cb-dialog {
  position: relative;
  margin: 0 auto;
  max-width: min(440px, calc(100% - 24px));
  transform: translateY(-100%);
  opacity: 1;
  transition: transform 180ms ease-out;
}
.cb-dialog-sheet-host .cb-dialog.open    { transform: translateY(0); }
.cb-dialog-sheet-host .cb-dialog.closing { transform: translateY(-100%); }
```

Note: the sheet `.cb-dialog` overrides the full-screen `transform: scale()` transition with a `translateY` slide, and stays `opacity: 1` (the dim provides the contrast, not a fade).

- [ ] **Step 5: Type-check.**

```
bunx tsc -p jsconfig.json 2>&1 | grep -E "dialog"
```
Expected: empty.

- [ ] **Step 6: Live verification (sheets + window-modal).**

At **http://localhost:8090** via Playwright:
1. Open an app window (e.g. `import('/js/app-registry.js').then(m=>m.openApp('filer'))`), then from devtools `import('/js/dialog.js').then(m=>m.confirmDialog('Sheet?'))`.
   - Confirm the sheet slides down from under the Filer titlebar, clipped to the window, dim over the body only — NOT full-screen.
   - Confirm the Filer body is non-interactive (clicking a tile does nothing) but the titlebar can still be dragged.
2. Open a SECOND window; confirm it's still clickable/focusable while the sheet is open (window-modal).
3. With the sheet's parent focused, Escape cancels and Enter accepts; click another window, then Escape — it should NOT close the sheet (keys gated to active parent).
4. Open a sheet on window A, then a dialog on window B → B gets its own sheet, A keeps its sheet (one per window).
5. Close the parent window while its sheet is open → no console error, the awaiting promise resolves (the sheet is gone).
6. From the empty desktop (no active window — `import('/js/window-manager/index.js').then(m=>console.log(m.activeWindow()))` returns null), open a dialog → full-screen fallback.
7. `pickPath` from a window → the file picker appears as a sheet on that window.
Check `browser_console_messages` (error) is empty after each.

- [ ] **Step 7: Commit.**

```
git add js/dialog.js css/cb-dialog.css
git commit -m "feat(dialog): window-attached sheets with inert window-modal blocking"
```

---

## Task 4: Window-close cleanup hardening + final sweep

**Files:**
- Modify: `js/dialog.js` (only if Step 1 finds a gap)

- [ ] **Step 1: Verify the MutationObserver cleanup is robust.**

The Task 3 observer watches `document.body` subtree for the parent's removal. Confirm it also fires for windows removed deep in the tree (windows live under `#content`, not directly under body). If the observer misses it, change `obs.observe(document.body, ...)` to observe `parentWin.parentNode` plus a connectivity check, or fall back to checking `parentWin.isConnected` on a `cb.windows.changed` subscription. Test by closing a window with an open sheet (Task 3 step 6.5) and confirming the awaiting promise resolves (e.g. `m.confirmDialog(...).then(v => console.log('resolved', v))` logs after close).

- [ ] **Step 2: Full call-site sweep.**

Exercise each dialog entry point that's commonly opened from a window, confirming it renders as a sheet and returns the right value:
- `confirmDialog` / `alertDialog` / `promptDialog` from a focused window
- `customDialog` (the file picker via `pickPath`) from a focused window
- A dialog triggered from the desktop right-click / Run dialog → full-screen
Run `grep -rn "alertDialog\|confirmDialog\|customDialog\|promptDialog\|pickPath" js --include=*.js | wc -l` to gauge coverage; spot-check 3–4 real flows (Filer delete confirm, document-window Open picker, a Settings dialog).

- [ ] **Step 3: Type-check the whole project (no regressions vs baseline).**

```
bunx tsc -p jsconfig.json 2>&1 | wc -l
```
Expected: equal to the pre-change baseline line count (pre-existing vendor errors only; no new `dialog.js` / `cb-dialog.css` / `window-manager` errors). Confirm with:
```
bunx tsc -p jsconfig.json 2>&1 | grep -E "dialog|window-manager"
```
Expected: empty.

- [ ] **Step 4: Mobile check.**

The old `html.mobile .cb-dialog-backdrop` / `.cb-dialog` rules referenced `.cb-dialog-backdrop`, which no longer exists. On mobile, dialogs should still be usable (full-screen is fine on a phone — there's no window metaphor). Verify the mobile rules either still apply to `.cb-dialog` directly or are updated. If broken, update the `html.mobile` block to target `.cb-dialog` (full-screen) and force full-screen mode on mobile (skip sheet parenting when `html.mobile`). Add to `openDialog` parent resolution: `if (document.documentElement.classList.contains('mobile')) parentWin = null;`.

- [ ] **Step 5: Commit any fixes.**

```
git add -A
git commit -m "fix(dialog): window-close cleanup + mobile full-screen fallback"
```

---

## Self-Review Notes

1. **Spec coverage:** attached sheet (Task 3 CSS slide + host) ✓; window-modal via inert (Task 3 step 2) ✓; other windows interactive (inert is scoped to the parent's cb-body only) ✓; full-screen fallback (Task 2 + Task 3 else-branch) ✓; one sheet per window + one full-screen slot (`win._cbSheet` + `screenDialog`) ✓; native `<dialog>` both modes ✓; keyboard window-modal gating (Task 3 broker handler gated to `.active`) ✓; window-close cleanup (Task 3 observer + Task 4 hardening) ✓; modern APIs `<dialog>`+`inert` ✓.

2. **Placeholders:** none — all steps carry concrete code/commands. Task 4 steps 1 & 4 are conditional ("if a gap is found") but specify exactly what to check and the fix to apply.

3. **Type/name consistency:** `teardownRecord(rec, result, resolve)` used uniformly; `rec` shape (`{ dialog, parent, observer, offKeys, reject }`) is consistent across Tasks 2–3; `win._cbSheet` and `screenDialog` are the only concurrency slots; `parentWin` is the resolved parent throughout. `.cb-dialog-sheet-host` / `.cb-dialog-sheet-dim` class names match between JS (Task 3 step 1) and CSS (Task 3 step 4).

4. **No test framework:** verification is type-check + live Playwright on :8090, per project convention. Each task's verification step enumerates concrete behaviors to check.

5. **Risk — broker vs native ESC:** full-screen uses native `cancel`/local keydown (no broker); sheets use the broker gated to active. They never both run for the same dialog. The `cb-dialog` broker handler from the old code is fully removed (no global Escape/Enter handler remains).
