# Boot Session — Login + Mobile Warning Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On boot, run a retro mobile-resolution warning (touch devices) and a Win2000-style first-run login (collects the user's name) behind a full-screen curtain; add a Start-menu "Log Off…" that re-raises the login.

**Architecture:** A new system module `js/boot-session.js` owns an opaque full-viewport curtain plus two panels (mobile warning, login). `js/main.js` mounts the curtain synchronously at the top of boot so the desktop builds behind it, then `await runBootSession()` at the end runs the gates and fades the curtain away. The login is generalized into `showLogin({ required })` so the Start menu can reuse it as "Log Off".

**Tech Stack:** Vanilla ES modules (no build step). Global CSS via `css/main.css` `@import`. Identity stored in IndexedDB (`js/identity.js`). Keyboard routing via `js/keyboard.js` `pushHandler`. Verified with Playwright (DOM/visual feature — `bun test` is for browser-free pure logic only, per CLAUDE.md; the show/skip predicates here are trivial inline conditionals with no headless-clean unit to extract).

---

## Testing approach

This feature is entirely DOM/visual, so verification is via **Playwright against the running dev server** (Eric keeps one running — ask for the port; do NOT start a server). Every task ends with a concrete browser check.

**State reset helper** (used throughout to simulate first run): in the Playwright session, run via `browser_evaluate`:

```js
() => new Promise((res) => {
  try { localStorage.clear(); } catch {}
  const req = indexedDB.deleteDatabase('cb-identity');
  req.onsuccess = req.onerror = req.onblocked = () => res(true);
})
```

Then reload the page. A fresh `cb-identity` DB means `screenName` is empty → first-run login fires. `?mobile=1` in the URL forces `isMobile()` true (see `js/mobile.js`).

---

## File Structure

- **Create** `js/boot-session.js` — curtain + mobile-warning panel + login panel; exports `mountBootCurtain()`, `runBootSession()`, `showLogin(opts)`.
- **Create** `css/boot-session.css` — curtain + panel styling using theme tokens.
- **Modify** `css/main.css` — add `@import "boot-session.css";`.
- **Modify** `js/main.js` — import + `mountBootCurtain()` early, `await runBootSession()` before `consumeLinkOnBoot()`.
- **Modify** `js/taskbar/start-menu.js` — import `showLogin`; add "Log Off…" shell item above "Lock".

---

## Task 1: Curtain + module skeleton, wired into boot

Build the opaque curtain and the module shell with no gates yet — `runBootSession()` just mounts the curtain and lifts it. Confirms the desktop boots behind the curtain with no flash and no regression.

**Files:**
- Create: `js/boot-session.js`
- Create: `css/boot-session.css`
- Modify: `css/main.css` (append one `@import`)
- Modify: `js/main.js`

- [ ] **Step 1: Create `css/boot-session.css`**

```css
/* Boot session — full-screen curtain shown during boot (and for "Log Off").
   Covers and disables the desktop until the user proceeds. Mirrors
   cb-dialog's chrome vocabulary (VT323, accent borders, scanline texture). */

.boot-curtain {
  position: fixed;
  inset: 0;
  z-index: 100000; /* above the z-index:10000 full-window game/effect layer */
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 1;
  transition: opacity 200ms ease-out;
  background:
    repeating-linear-gradient(
      0deg,
      transparent 0px, transparent 1px,
      rgb(var(--c-accent) / 0.04) 1px, rgb(var(--c-accent) / 0.04) 2px
    ),
    linear-gradient(160deg, rgb(var(--c-accent) / 0.40), var(--bg-window));
}
.boot-curtain.fade-in  { opacity: 0; }
.boot-curtain.visible  { opacity: 1; }
.boot-curtain.closing  { opacity: 0; }

.boot-panel {
  min-width: 320px;
  max-width: 420px;
  border: 1px solid rgb(var(--c-accent) / 0.6);
  background: var(--bg-window);
  box-shadow: 2px 2px 0 rgb(var(--c-accent) / 0.25);
  color: rgb(var(--c-fg) / 0.95);
  font-family: 'VT323', monospace;
  background-image: repeating-linear-gradient(
    0deg,
    transparent 0px, transparent 1px,
    rgb(var(--c-accent) / 0.03) 1px, rgb(var(--c-accent) / 0.03) 2px
  );
  overflow: hidden;
}

.boot-panel-titlebar {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 20px;
  padding: 0 6px;
  border-bottom: 1px solid rgb(var(--c-accent) / 0.55);
  background: repeating-linear-gradient(
    0deg,
    transparent 0px, transparent 1px,
    rgb(var(--c-accent) / 0.25) 1px, rgb(var(--c-accent) / 0.25) 2px
  );
}
.boot-panel-titlebar .cb-title {
  font-size: 14px;
  letter-spacing: 0.05em;
  padding: 0 10px;
  height: 18px;
  line-height: 18px;
  color: rgb(var(--c-fg) / 0.85);
  background: var(--bg-button);
}

.boot-panel-body {
  padding: 16px 16px 12px;
  font-size: 17px;
  line-height: 1.35;
}
.boot-text { margin: 0 0 12px; }

.boot-field-label { display: block; margin-bottom: 4px; font-size: 16px; }
.boot-field { width: 100%; box-sizing: border-box; }

.boot-checkbox {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 16px;
  cursor: var(--cursor-pointer);
}

.boot-panel-actions {
  gap: 8px;
  padding: 0 12px 12px;
}
```

- [ ] **Step 2: Register the stylesheet — append to `css/main.css`**

After the last `@import` line (`@import "icons.css";`), add:

```css
@import "boot-session.css";
```

- [ ] **Step 3: Create `js/boot-session.js` skeleton (curtain only, no gates)**

```js
// Boot session: the full-screen curtain shown during boot, plus the
// mobile-resolution warning and the Win2000-style login panel rendered
// on it. The curtain covers (and disables) the desktop until the user
// proceeds. This is system chrome, not an app — module-level state for
// the live curtain is intentional (the no-module-state rule is for apps).

import { isMobile } from './mobile.js';
import { loadOrCreate, setScreenName, current } from './identity.js';
import { pushHandler } from './keyboard.js';

const MOBILE_WARN_KEY = 'cb.boot.mobileWarningDismissed';

let bootCurtain = null;

// Synchronously mount the opaque boot curtain. Called at the very top of
// the bootstrap so the desktop builds behind it with no flash.
export function mountBootCurtain() {
  bootCurtain = document.createElement('div');
  bootCurtain.className = 'boot-curtain visible';
  document.body.appendChild(bootCurtain);
  return bootCurtain;
}

function removeCurtain(c) {
  c.classList.add('closing');
  setTimeout(() => c.remove(), 220);
}

// Boot sequence: mobile warning (if applicable) → first-run login (if no
// name yet) → lift the curtain to reveal the desktop.
export async function runBootSession() {
  const c = bootCurtain || mountBootCurtain();
  // (gates added in later tasks)
  removeCurtain(c);
  bootCurtain = null;
}
```

- [ ] **Step 4: Wire into `js/main.js` — import**

Add to the import block near the other system imports (e.g. after the `consumeLinkOnBoot` import line):

```js
import { mountBootCurtain, runBootSession } from './boot-session.js';
```

- [ ] **Step 5: Mount the curtain early in `js/main.js`**

The current file has `await initVFS();` as the first runtime statement (around line 49). Immediately **before** it, add:

```js
// Cover the screen before anything renders; the desktop builds behind it.
mountBootCurtain();
```

- [ ] **Step 6: Run the boot session before invite-link routing in `js/main.js`**

At the end of the file, the current last two lines are a comment and `consumeLinkOnBoot();`. Replace:

```js
// Registry + desktop are ready by here; route an invite web link if we
// were opened via one.
consumeLinkOnBoot();
```

with:

```js
// Desktop is fully built behind the boot curtain. Run the boot session
// (mobile warning + first-run login), then lift the curtain. Invite-link
// routing runs only after the user has logged in.
await runBootSession();
consumeLinkOnBoot();
```

- [ ] **Step 7: Verify in Playwright**

Navigate to the dev server (ask Eric for the port, e.g. `http://localhost:8000/`). Reset state (helper above) and reload.

Expected: a brief blue-tinted curtain appears over boot, then fades to reveal a fully-working desktop (taskbar, desktop icons, Start button all functional). No JS console errors. `browser_take_screenshot` after load shows the normal desktop. This confirms the curtain mounts/lifts and there's no regression — gates come next.

- [ ] **Step 8: Commit**

```bash
git add js/boot-session.js css/boot-session.css css/main.css js/main.js
git commit -m "feat(boot): full-screen boot curtain scaffolding"
```

---

## Task 2: First-run login panel

Add `showLogin({ required })` (the core panel) and gate it in `runBootSession()` on an empty `screenName`. Includes keyboard handling (Enter submits) and identity-load error handling.

**Files:**
- Modify: `js/boot-session.js`

- [ ] **Step 1: Add the panel builder + `showLogin` to `js/boot-session.js`**

Insert these helpers above `runBootSession` (after `removeCurtain`):

```js
function makeCurtain() {
  const c = document.createElement('div');
  c.className = 'boot-curtain fade-in';
  document.body.appendChild(c);
  requestAnimationFrame(() => { c.classList.remove('fade-in'); c.classList.add('visible'); });
  return c;
}

// Build an empty Win2000-style panel (titlebar + body + actions row) on
// the given curtain. Returns the parts the caller fills in.
function buildPanel(curtain, title) {
  const panel = document.createElement('div');
  panel.className = 'boot-panel';

  const tb = document.createElement('div');
  tb.className = 'boot-panel-titlebar';
  const t = document.createElement('span');
  t.className = 'cb-title';
  t.textContent = title;
  tb.appendChild(t);
  panel.appendChild(tb);

  const body = document.createElement('div');
  body.className = 'boot-panel-body';
  panel.appendChild(body);

  const actions = document.createElement('div');
  actions.className = 'cb-actions boot-panel-actions';
  panel.appendChild(actions);

  curtain.appendChild(panel);
  return { panel, body, actions };
}

// Win2000-style logon. required:true (boot) → no Cancel, empty field, a
// name is mandatory to continue. required:false (Log Off) → Cancel button,
// field pre-filled with the current name and selected. When called without
// a curtain (Log Off), creates and tears down its own curtain.
export function showLogin({ required = true, curtain = null } = {}) {
  const ownCurtain = !curtain;
  const c = curtain || makeCurtain();
  return new Promise((resolve) => {
    const { panel, body, actions } = buildPanel(c, 'Log On to pc');

    const label = document.createElement('label');
    label.className = 'boot-field-label';
    label.textContent = 'User name:';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'cb-input-flat boot-field';
    if (!required) {
      const cur = current()?.screenName || '';
      if (cur) input.value = cur;
    }
    body.appendChild(label);
    body.appendChild(input);

    const logOn = document.createElement('button');
    logOn.className = 'cb-dialog-btn primary';
    logOn.textContent = 'Log On';
    const sync = () => { logOn.disabled = input.value.trim() === ''; };
    input.addEventListener('input', sync);
    sync();

    let off = null;
    const finish = async (commit) => {
      if (commit) {
        const name = input.value.trim();
        if (!name) return;
        await setScreenName(name);
      }
      if (off) off();
      if (ownCurtain) removeCurtain(c);
      else panel.remove(); // boot: leave the curtain for runBootSession to lift
      resolve();
    };

    if (!required) {
      const cancel = document.createElement('button');
      cancel.className = 'cb-dialog-btn';
      cancel.textContent = 'Cancel';
      cancel.addEventListener('click', () => finish(false));
      actions.appendChild(cancel);
    }
    logOn.addEventListener('click', () => finish(true));
    actions.appendChild(logOn);

    off = pushHandler('boot-login', (e) => {
      if (e.key === 'Enter') { if (!logOn.disabled) finish(true); return true; }
      if (e.key === 'Escape' && !required) { finish(false); return true; }
      return false;
    });

    setTimeout(() => { input.focus(); input.select(); }, 0);
  });
}
```

- [ ] **Step 2: Gate the login in `runBootSession`**

Replace the body of `runBootSession` (the `// (gates added in later tasks)` line) with:

```js
  let id = null;
  try {
    id = await loadOrCreate();
  } catch (e) {
    console.error('boot-session: identity load failed; skipping login', e);
  }
  if (id && !id.screenName) {
    await showLogin({ required: true, curtain: c });
  }
```

so `runBootSession` reads:

```js
export async function runBootSession() {
  const c = bootCurtain || mountBootCurtain();
  let id = null;
  try {
    id = await loadOrCreate();
  } catch (e) {
    console.error('boot-session: identity load failed; skipping login', e);
  }
  if (id && !id.screenName) {
    await showLogin({ required: true, curtain: c });
  }
  removeCurtain(c);
  bootCurtain = null;
}
```

- [ ] **Step 3: Verify first-run login in Playwright**

Navigate to the dev server, run the state-reset helper, reload.

Expected: curtain stays up with a centered "Log On to pc" panel and a "User name:" field; the **Log On** button is disabled. Type a name (`browser_type`) → button enables → click (or press Enter) → curtain lifts, desktop appears. `browser_take_screenshot` confirms the panel, then the desktop.

- [ ] **Step 4: Verify the name persisted + no re-prompt on reload**

Without resetting, reload the page.

Expected: no login panel; curtain lifts immediately to the desktop. Confirm the stored name via `browser_evaluate`:

```js
() => new Promise((res) => {
  const r = indexedDB.open('cb-identity', 1);
  r.onsuccess = () => {
    const db = r.result;
    const tx = db.transaction('identity', 'readonly'); // store name may differ — see note
    const store = tx.objectStore(tx.objectStoreNames[0]);
    const all = store.getAll();
    all.onsuccess = () => res(all.result.map(x => x.screenName));
  };
  r.onerror = () => res('err');
})
```

(If the store name differs, the snippet already falls back to `objectStoreNames[0]`.) Expected: the array contains the name you typed.

- [ ] **Step 5: Verify Enter submits and desktop is inert under the curtain**

Reset state, reload. With the login showing, press Tab/click around the desktop area behind the panel — nothing on the desktop reacts (curtain captures events). Type a name and press **Enter** (`browser_press_key Enter`) → logs in. Confirms keyboard handler + pointer blocking.

- [ ] **Step 6: Commit**

```bash
git add js/boot-session.js
git commit -m "feat(boot): first-run login panel collects screen name"
```

---

## Task 3: Mobile-resolution warning

Add the warning panel + its boot gate (mobile and not previously dismissed), with a "Don't show this again" checkbox that writes a localStorage flag.

**Files:**
- Modify: `js/boot-session.js`

- [ ] **Step 1: Add `showMobileWarning` + dismissal helper to `js/boot-session.js`**

Insert above `runBootSession` (e.g. after `showLogin`):

```js
function mobileWarningDismissed() {
  try { return localStorage.getItem(MOBILE_WARN_KEY) === '1'; } catch { return false; }
}

// Retro "your display may be too small" notice. Single OK button plus an
// unchecked "Don't show this again" checkbox that persists suppression.
function showMobileWarning(curtain) {
  return new Promise((resolve) => {
    const { panel, body, actions } = buildPanel(curtain, 'Display Notice');

    const msg = document.createElement('p');
    msg.className = 'boot-text';
    msg.textContent =
      'This system is optimized for a display of 800 × 600 or larger. ' +
      'Your device may not meet the recommended resolution — some windows ' +
      'may extend beyond the edges of the screen. Click OK to continue anyway.';
    body.appendChild(msg);

    const cbLabel = document.createElement('label');
    cbLabel.className = 'boot-checkbox';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cbLabel.appendChild(cb);
    cbLabel.appendChild(document.createTextNode("Don't show this again"));
    body.appendChild(cbLabel);

    const ok = document.createElement('button');
    ok.className = 'cb-dialog-btn primary';
    ok.textContent = 'OK';

    let off = null;
    const finish = () => {
      if (cb.checked) { try { localStorage.setItem(MOBILE_WARN_KEY, '1'); } catch {} }
      if (off) off();
      panel.remove();
      resolve();
    };
    ok.addEventListener('click', finish);
    actions.appendChild(ok);

    off = pushHandler('boot-mobile-warning', (e) => {
      if (e.key === 'Enter' || e.key === 'Escape') { finish(); return true; }
      return false;
    });

    setTimeout(() => ok.focus(), 0);
  });
}
```

- [ ] **Step 2: Gate the warning at the start of `runBootSession`**

Add as the **first** gate, immediately after `const c = bootCurtain || mountBootCurtain();`:

```js
  if (isMobile() && !mobileWarningDismissed()) {
    await showMobileWarning(c);
  }
```

- [ ] **Step 3: Verify the warning fires on mobile (fresh)**

Navigate to the dev server with `?mobile=1` (e.g. `http://localhost:8000/?mobile=1`), run the state-reset helper, reload (keep `?mobile=1`).

Expected: "Display Notice" panel with the resolution copy, an unchecked checkbox, and an OK button. Click OK → the login panel appears next (mobile warning → login order). Screenshot both stages.

- [ ] **Step 4: Verify "Don't show this again" suppresses it**

Reset state, reload with `?mobile=1`. On the warning, check the box (`browser_click` the checkbox), click OK, finish login. Then reload with `?mobile=1` again **without** resetting.

Expected: no warning panel this time. (Login is also skipped now since a name exists — curtain lifts straight to desktop.) Confirm the flag via `browser_evaluate(() => localStorage.getItem('cb.boot.mobileWarningDismissed'))` → `"1"`.

- [ ] **Step 5: Verify desktop (non-mobile) shows no warning**

Navigate without `?mobile=1`, reset state, reload. Expected: no Display Notice — straight to the login (first run) then desktop. Confirms the `isMobile()` gate.

- [ ] **Step 6: Commit**

```bash
git add js/boot-session.js
git commit -m "feat(boot): mobile resolution warning with dismiss-forever option"
```

---

## Task 4: "Log Off…" Start-menu item

Wire the cancelable, pre-filled login into the Start menu.

**Files:**
- Modify: `js/taskbar/start-menu.js`

- [ ] **Step 1: Import `showLogin` in `js/taskbar/start-menu.js`**

Add near the other imports (e.g. below the `lockScreen` import on line 15):

```js
import { showLogin } from '../boot-session.js';
```

- [ ] **Step 2: Add the "Log Off…" shell item above "Lock"**

In the shell-items block, the current order is `Run…` then `Lock` (around lines 124–133). Insert a new item **between** them — directly before the `Lock` push:

```js
  items.push({
    label: 'Log Off…',
    icon: 'px-logout',
    activate: () => showLogin({ required: false }),
  });
```

so the section reads: PC, Settings, Run…, **Log Off…**, Lock.

- [ ] **Step 3: Verify Log Off in Playwright**

Navigate to the dev server with a name already set (log in first if needed so `screenName` exists). Open the Start menu (`browser_click` the Start button), click **Log Off…**.

Expected: a curtain fades in with the "Log On to pc" panel; the **User name** field is pre-filled with the current name and selected; a **Cancel** button is present alongside **Log On**.

- [ ] **Step 4: Verify Cancel returns unchanged**

With the Log Off panel up, click **Cancel** (or press Escape). Expected: curtain fades away, desktop unchanged, name unchanged (verify via the IDB read from Task 2 Step 4).

- [ ] **Step 5: Verify a new name is saved**

Open Start → Log Off… again, clear the field and type a different name, click **Log On**. Expected: curtain lifts; re-open Start → Log Off… and confirm the field now pre-fills the new name (and the IDB read shows it).

- [ ] **Step 6: Commit**

```bash
git add js/taskbar/start-menu.js
git commit -m "feat(start-menu): Log Off re-raises the login curtain"
```

---

## Final verification

- [ ] **Typecheck:** `bunx tsc -p jsconfig.json` — no new errors from the touched files.
- [ ] **End-to-end (desktop):** reset state, reload (no `?mobile=1`) → login only → name persists → reload → straight to desktop → Start → Log Off… → change name → works.
- [ ] **End-to-end (mobile):** reset state, reload `?mobile=1` → warning → OK → login → desktop; dismiss-forever then reload → no warning.
- [ ] **No console errors** across the above.
```
