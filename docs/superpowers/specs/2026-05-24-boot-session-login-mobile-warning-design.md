# Boot session — login + mobile warning — design

**Date:** 2026-05-24
**Topic:** When the PC boots, run two retro gates behind a full-screen curtain: a mobile-resolution warning (on touch devices) and a Win2000-style login that collects the user's name on first run.

## Problem

The system boots straight to the desktop. Two things are missing:

1. **No name is collected up front.** `identity.screenName` starts `null` and is filled lazily by whichever app first needs it (in practice Buddies' sign-on). Until then every networked app falls back to `'anon'`/`'Anonymous'`. There's no moment where the user simply tells the system who they are.
2. **No mobile guidance.** The desktop metaphor is built for a large screen. On a phone the user gets no heads-up; `js/mobile.js` already detects coarse-pointer devices (`html.mobile`) but nothing surfaces it.

## Goals

- On boot, if on a mobile/coarse-pointer device, show a retro "resolution not supported" warning with an **OK** button that lets the user continue, plus an unchecked **"Don't show this again"** checkbox that suppresses it on that device.
- On boot, if `identity.screenName` is empty, show a Win2000-style logon panel that collects a name and stores it via `setScreenName`.
- Both gates sit on a single full-screen **curtain** that covers (and makes inert) the desktop until the user proceeds — authentic logon feel, no flash of the desktop building behind it.
- A **"Log Off…"** Start-menu item re-raises the same curtain + login over the running desktop, letting the user change their name (or cancel back out).
- Reuse existing chrome (theme tokens, `.cb-dialog-btn` button classes); no new visual language.

## Non-goals

- Password, account switching, re-login, or a "Shut Down" button. First-run name collection only.
- Showing the login on every boot — once a name exists, login is skipped. (Mobile warning still shows every boot unless dismissed via the checkbox.)
- Touching the lazy `setScreenName` model in other apps. Buddies etc. keep working; the boot login just populates the name earlier when it can.
- "Log Off" closing windows or resetting session/desktop state. It only re-raises the login curtain and updates the name on submit.
- Live re-evaluation of mobile mode. `isMobile()` is decided once at load (existing behavior).

## Architecture

A new top-level system module **`js/boot-session.js`** owns the whole flow, with styling in **`css/boot-session.css`**.

```js
// js/boot-session.js
export async function runBootSession() { ... }       // boot: mobile warning + first-run login
export async function showLogin(opts) { ... }        // { required } — also used by "Log Off"
```

`runBootSession()` sequence:

1. **Curtain up.** Synchronously create an opaque full-viewport overlay (`.boot-curtain`) at a very high z-index (above the `z-index:10000` game-canvas layer) with pointer-events capturing, appended to `<body>`. Because this happens before the desktop is revealed, there's no flash.
2. **Mobile warning** — only if `isMobile()` (from `js/mobile.js`) **and** `localStorage` flag `cb.boot.mobileWarningDismissed` is not set. A centered `.boot-panel` on the curtain:
   - Retro copy in the spirit of: *"This system is optimized for a display of 800 × 600 or larger. Your device may not meet the recommended resolution. Some windows may not fit on screen. Click OK to continue anyway."*
   - A plain `<input type="checkbox">` + label **"Don't show this again"** (unchecked by default; checkbox is a known UI gap per CLAUDE.md — acceptable here).
   - A single **OK** button (`.cb-dialog-btn.primary`). On OK, if checked → set the localStorage flag. Resolves and removes the panel.
3. **Login** — only if `(await loadOrCreate()).screenName` is empty. Calls `showLogin({ required: true })` (see below).
4. **Curtain down.** Fade the curtain out and remove it, revealing the ready desktop.

### `showLogin(opts)`

Shared login panel, raised on its own curtain (or the boot curtain when called during boot). A `.boot-panel` styled as a Win2000 logon:

- Title row "Log On to pc".
- **User name** label + text `<input>` (reuse `.cb-input-flat`).
- **Log On** button (`.cb-dialog-btn.primary`), disabled until the trimmed value is non-empty.
- On submit → `await setScreenName(name.trim())`, then drop the curtain.

`opts.required` (default `true`, used at boot): no Cancel — a name is required to continue; field starts empty.

`opts.required: false` (used by **Log Off**): adds a **Cancel** button that drops the curtain unchanged; the field is pre-filled with the current `screenName` and selected.

If neither gate fires (name already set, not mobile / warning dismissed), the curtain is removed immediately.

### Keyboard

The login input claims focus on mount. Following `dialog.js`'s pattern, the panel registers via `pushHandler` from `js/keyboard.js` so **Enter** submits and the global keyboard broker doesn't swallow typing into the field. The handler is unregistered on teardown.

## Integration with `js/main.js`

- Add `import { runBootSession } from './boot-session.js';` and `import { importCss } from './css-import.js';` (or load the CSS inside the module).
- Mount the curtain at the **top** of the bootstrap (right after the `./mobile.js` import side-effect has set `html.mobile`) so it covers the screen while the rest of boot runs.
- `await runBootSession()` as the final step, after the existing reveal logic (`initDesktop`, etc.), so the desktop is fully built behind the curtain before it lifts.

Exact placement: keep the heavy `initVFS`/`seedSystemDefaults`/taskbar/desktop bootstrap as-is; the curtain is mounted early and `runBootSession()` is awaited at the end where `consumeLinkOnBoot()` currently sits — invite-link routing runs after the user has logged in.

## Start menu — "Log Off…"

In `js/taskbar/start-menu.js`, the bottom shell section already holds `Run…` and `Lock`. Add a **"Log Off…"** item directly above `Lock`:

```js
items.push({ label: 'Log Off…', icon: 'px-user', activate: () => showLogin({ required: false }) });
```

`px-user` (or `px-logout` if available — verify against `css/icons.css`; add to `pc/` only if neither exists, per the icons rule). `Lock` (screensaver takeover via `lockScreen()`) is a separate concept and stays as-is.

## Data / persistence

- **Name:** `identity.setScreenName(name)` (existing) → IndexedDB identity record. Read via `loadOrCreate()`.
- **Mobile-warning suppression:** `localStorage['cb.boot.mobileWarningDismissed'] = '1'`.

## Error handling

- `loadOrCreate()` failures (IDB unavailable) shouldn't trap the user behind the curtain. Wrap the identity read; on failure, skip the login gate and reveal the desktop (the app degrades to the existing lazy-name behavior).
- `localStorage` access is wrapped in try/catch (matching `js/mobile.js`'s defensive reads).

## Testing

DOM/visual feature → verified with **Playwright** (per CLAUDE.md, `bun test` is for browser-free pure logic only):

- Fresh profile, `?mobile=1`: mobile warning appears → OK → login appears → enter name → desktop revealed.
- Reload with a name already stored: no login; curtain lifts immediately.
- Mobile warning with "Don't show this again" ticked → reload `?mobile=1` → warning does not reappear; login still gates if no name.
- Desktop pointer/keyboard is inert while the curtain is up; typing lands in the login field.
- Start menu → "Log Off…" raises the curtain with the current name pre-filled; submitting a new name updates it; Cancel returns to the desktop unchanged.

The suppression / empty-name predicates are trivial inline conditionals, not separate units.

## Files

- `js/boot-session.js` — new. `runBootSession()` + `showLogin(opts)`; curtain + mobile-warning panel + login panel.
- `css/boot-session.css` — new. Curtain + panel styling, theme tokens.
- `js/main.js` — mount curtain early; `await runBootSession()` before invite-link routing.
- `js/taskbar/start-menu.js` — add "Log Off…" shell item calling `showLogin({ required: false })`.
