# Screensavers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add true idle-triggered screensavers to the `/dev/codebutler` desktop. Idle picks a visual at random from a user-enabled pool (existing wallpapers + two new saver-only visuals). Dismissal goes through a CRT-styled fake unlock prompt with easter-egg passwords; ESC always bypasses.

**Architecture:**
- New `js/screensaver-orchestrator.js` owns idle timing, takeover state, lock prompt, and config persistence.
- New `kind: 'saver'` in `js/app-registry.js` for saver-only visuals (hidden from desktop menu). Existing wallpapers (kind `wallpaper`) are reused as savers without changes.
- `js/canvas-grid.js` gains a saver-mode flag that fills the canvas with black and skips non-saver passes; CSS class `body.saver-active` lifts `#grid` above page content via z-index.
- New windowed app `saver-config` (also a registry entry) is the configuration UI.

**Tech Stack:** Vanilla ES modules, HTML5 canvas (existing canvas-grid + `registerLayer`), CSS, localStorage. No build step. The keyboard broker in `js/keyboard.js` (`pushHandler`) is the canonical way to register keydown handlers — use it, not `window.addEventListener('keydown', ...)`.

---

## Notes

- **Spec path deviation:** The spec puts new saver-only visuals under `js/apps/savers/<id>/`. The current codebase uses flat `js/apps/<id>/` for every other wallpaper and app, so this plan uses flat paths (`js/apps/bouncing-logo/`, `js/apps/starfield/`, `js/apps/saver-config/`) for consistency. The spec is otherwise authoritative.
- **Dev server:** No build tooling. To run locally:
  ```bash
  cd /Users/eric/Code/grid && python3 -m http.server 8000
  # then open http://localhost:8000 in a browser
  ```
- **Manual testing:** No automated test framework exists in this repo. Each task ends with a "Verify in browser" checklist. Use Cmd-Shift-R / Ctrl-Shift-R to hard-reload between checks so module caching doesn't bite.
- **DevTools console pokes:** Several verification steps use the console to drive functions directly. Modules are accessible via dynamic import: `(await import('/js/canvas-grid.js')).enterSaverMode()`.

## File structure

### New files

| Path | Purpose |
|---|---|
| `js/screensaver-orchestrator.js` | Singleton. Idle timer, input listeners, visibility-change handling, saver activation/dismissal, lock-prompt DOM and state, config persistence, preview flow. |
| `js/apps/bouncing-logo/index.js` | New saver-only visual. Bouncing DVD-style `/dev/codebutler` text on the grid canvas. |
| `js/apps/starfield/index.js` | New saver-only visual. Starfield warp on the grid canvas. |
| `js/apps/saver-config/index.js` | New windowed app: config UI for the screensaver (enabled pool, timeout, Preview). |
| `css/cb-screensaver.css` | Styles for backdrop, body.saver-active z-index lift, lock prompt CRT box, saver-config window controls. |

### Modified files

| Path | Change |
|---|---|
| `js/canvas-grid.js` | Add `enterSaverMode()` / `exitSaverMode()` exports. Short-circuit branch in `draw()`. |
| `js/app-registry.js` | Add `kind: 'saver'` plus three new entries (`bouncing-logo`, `starfield`, `saver-config`). Add `startApp(id, ...args)`, `stopApp(id)`, `currentVisualId()`, `eligibleSaverIds()` helpers. |
| `js/desktop-menu.js` | No edit required (`saver-config` is `kind: 'windowed'` so it appears in the APPS section automatically; `saver`-kind entries are filtered out by the existing kind allowlist). |
| `js/main.js` | Import and call `initScreensaver()` after the rest of init. |
| `css/main.css` | `@import "cb-screensaver.css";` |

---

## Task 1: Canvas-grid saver-mode primitive

**Files:**
- Modify: `js/canvas-grid.js`

- [ ] **Step 1: Add saver-mode flag and exports**

Open `js/canvas-grid.js`. Find the `registerLayer` block near line 461:

```js
let layers = [];
export function registerLayer(fn) {
  layers.push(fn);
  return () => { layers = layers.filter((l) => l !== fn); };
}
```

Insert immediately after it:

```js
// Saver mode flips two things in draw():
//   1. background fills solid black instead of theme.bg
//   2. every non-saver pass (trail / hover / grid lines / pulses /
//      crosshair / label) is skipped, leaving only registered layers
// The CSS z-index lift of #grid above page content is handled
// separately by the orchestrator via `body.saver-active`.
let saverMode = false;
export function enterSaverMode() { saverMode = true; }
export function exitSaverMode()  { saverMode = false; }
export function isSaverMode()    { return saverMode; }
```

- [ ] **Step 2: Short-circuit `draw()` when in saver mode**

In the same file, find the top of `function draw(now) {` (around line 79). Insert a saver-mode branch right after the `oY` line so the new branch returns before any of the existing per-frame work runs:

```js
function draw(now) {
  const c = t();
  const oY = -(window.scrollY % CELL);

  if (saverMode) {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    const dt = lastDrawTime ? (now - lastDrawTime) / 1000 : 0.016;
    lastDrawTime = now;
    if (layers.length) {
      for (const layer of layers) {
        layer({ ctx, theme: c, now, dt, W, H, CELL, oY, cols, rows });
      }
    }
    requestAnimationFrame(draw);
    return;
  }

  ctx.fillStyle = c.bg;
  // …rest of existing draw body unchanged…
```

Do NOT touch the rest of `draw()`. The new block returns before any of the grid-line / pulse / crosshair / label work.

- [ ] **Step 3: Verify in browser**

Start the dev server (`python3 -m http.server 8000`) and open `http://localhost:8000`.

In DevTools console:

```js
const cg = await import('/js/canvas-grid.js');
cg.enterSaverMode();   // grid canvas should turn solid black; grid lines, crosshairs, hover all gone
// Hover/move: nothing should appear on the canvas (windows + UI still visible because canvas is still behind them)
cg.exitSaverMode();    // grid lines + behavior restored on next frame
cg.isSaverMode();      // false
```

Expected:
- After `enterSaverMode()`: the visible blueprint grid disappears; canvas paints pure black behind the windows. Mouse movement no longer leaves a crosshair trail on the canvas (the windows themselves still respond — that's expected).
- After `exitSaverMode()`: blueprint returns immediately.
- No console errors.

- [ ] **Step 4: Commit**

```bash
git add js/canvas-grid.js
git commit -m "feat(savers): canvas-grid saver-mode draw branch"
```

---

## Task 2: Takeover CSS + backdrop + lock-prompt scaffolding

**Files:**
- Create: `css/cb-screensaver.css`
- Modify: `css/main.css`

- [ ] **Step 1: Create the stylesheet**

Create `css/cb-screensaver.css` with the full takeover CSS plus the (currently-unused) lock prompt styling. Both are added now so subsequent tasks just toggle classes — no further CSS work required.

```css
/* Screen saver takeover. The orchestrator toggles body.saver-active
   when a saver is running. While that class is set:
     - #grid is lifted above page content via z-index
     - #saver-backdrop fades to opaque (covers windows/dock underneath)
   The grid canvas continues painting (it just renders pure black + the
   active saver's layer; the saver-mode flag in canvas-grid.js handles
   that side).

   The unlock prompt (#saver-lock) is rendered above #grid; its visibility
   is gated on a separate `.visible` class so the prompt can fade in/out
   independently of the saver activation itself. */

#saver-backdrop {
  position: fixed;
  inset: 0;
  background: #000;
  z-index: 9997;
  opacity: 0;
  transition: opacity 200ms ease;
  pointer-events: none;
}

body.saver-active #saver-backdrop {
  opacity: 1;
  pointer-events: auto;
}

body.saver-active #grid {
  z-index: 9998;
}

#saver-lock {
  position: fixed;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  z-index: 9999;
  font-family: "Share Tech Mono", "VT323", monospace;
  font-size: 18px;
  color: #4af;
  text-shadow: 0 0 6px rgba(80, 160, 255, 0.55);
  padding: 18px 22px;
  border: 1px solid rgba(80, 160, 255, 0.35);
  background: rgba(0, 12, 24, 0.85);
  min-width: 360px;
  opacity: 0;
  transition: opacity 120ms ease;
  pointer-events: none;
}

#saver-lock.visible {
  opacity: 1;
  pointer-events: auto;
}

#saver-lock .saver-prompt {
  margin-bottom: 8px;
  white-space: pre-wrap;
  opacity: 0.85;
}

#saver-lock .saver-line {
  display: flex;
  align-items: center;
  gap: 6px;
}

#saver-lock .saver-line .saver-label {
  opacity: 0.85;
}

#saver-lock input {
  flex: 1;
  background: transparent;
  border: none;
  outline: none;
  color: inherit;
  font-family: inherit;
  font-size: inherit;
  caret-color: #4af;
  letter-spacing: 0.06em;
  padding: 0;
}

#saver-lock .saver-reject {
  margin-top: 10px;
  min-height: 1.2em;
  color: #f88;
  text-shadow: 0 0 6px rgba(255, 130, 130, 0.5);
}

#saver-lock .saver-hint {
  margin-top: 4px;
  font-size: 12px;
  opacity: 0.4;
}

/* Saver-config window controls. Sits alongside the existing app CSS files. */
.saver-config-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px 14px;
  font-family: "Share Tech Mono", "VT323", monospace;
  font-size: 13px;
  min-width: 280px;
}

.saver-config-body .row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.saver-config-body label.saver-row {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  user-select: none;
}

.saver-config-body .pool {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 220px;
  overflow-y: auto;
}

.saver-config-body select,
.saver-config-body button {
  font: inherit;
  color: inherit;
  background: rgba(80, 160, 255, 0.08);
  border: 1px solid rgba(80, 160, 255, 0.35);
  padding: 4px 8px;
  cursor: pointer;
}

.saver-config-body button:hover {
  background: rgba(80, 160, 255, 0.18);
}

.saver-config-body .empty-hint {
  color: #f88;
  opacity: 0.85;
}
```

- [ ] **Step 2: Import the stylesheet from main.css**

Open `css/main.css`. The file is a flat list of `@import` statements (see file head). Add a new line keeping the existing alphabetical-ish order:

```css
@import "cb-notes.css";
@import "cb-player.css";
@import "cb-screensaver.css";
@import "cb-timeline.css";
@import "cb-window.css";
```

(Insert `@import "cb-screensaver.css";` after `cb-player.css` — exact ordering doesn't matter, but keep the file tidy.)

- [ ] **Step 3: Verify in browser**

Reload (`Cmd-Shift-R`). In DevTools console:

```js
// Simulate what the orchestrator will eventually do:
const backdrop = document.createElement('div');
backdrop.id = 'saver-backdrop';
document.body.appendChild(backdrop);
const cg = await import('/js/canvas-grid.js');
cg.enterSaverMode();
document.body.classList.add('saver-active');
```

Expected:
- A ~200 ms fade to a fully-black screen — windows/dock vanish behind the backdrop and the lifted grid canvas.
- No console errors.

Now undo:

```js
document.body.classList.remove('saver-active');
cg.exitSaverMode();
backdrop.remove();
```

Expected:
- ~200 ms fade-out; desktop returns.

- [ ] **Step 4: Commit**

```bash
git add css/cb-screensaver.css css/main.css
git commit -m "feat(savers): takeover CSS + lock-prompt scaffolding"
```

---

## Task 3: Registry — `saver` kind + helper functions

**Files:**
- Modify: `js/app-registry.js`

- [ ] **Step 1: Extend `launchApp` mutual exclusion to cover both kinds**

Open `js/app-registry.js`. Find the wallpaper branch in `launchApp` (around line 159). Update the mutual-exclusion loop so a starting wallpaper stops any other wallpaper OR saver, and vice-versa. Replace the existing wallpaper branch with:

```js
  if (entry.kind === 'wallpaper' || entry.kind === 'saver') {
    if (entry.isActive(mod)) { entry.stop(mod); return; }
    // Mutual exclusion across wallpapers AND savers (only one visual
    // at a time). Only check apps we've already loaded — unloaded ones
    // can't be active.
    for (const [otherId, otherEntry] of Object.entries(APPS)) {
      if (otherEntry.kind !== 'wallpaper' && otherEntry.kind !== 'saver') continue;
      if (otherId === id) continue;
      if (!loaded.has(otherId)) continue;
      const otherMod = loaded.get(otherId);
      if (otherEntry.isActive(otherMod)) otherEntry.stop(otherMod);
    }
    entry.start(mod, ...args);
    return;
  }
```

Note: the `return` is added at the end so future kinds appended below this branch don't accidentally fall through.

- [ ] **Step 2: Extend `isAppActive` to recognise the saver kind**

Same file, `isAppActive` near the end:

```js
export function isAppActive(id) {
  if (!loaded.has(id)) return false;
  const entry = APPS[id];
  const mod = loaded.get(id);
  if (entry.kind === 'windowed')  return entry.isVisible(mod);
  if (entry.kind === 'wallpaper' || entry.kind === 'saver') return entry.isActive(mod);
  return false;
}
```

- [ ] **Step 3: Add explicit start/stop/current helpers**

Append these exports to the bottom of `js/app-registry.js`:

```js
// Non-toggling start. Stops any currently-running visual of either kind
// (mutual exclusion) before starting the requested one. Idempotent: if
// the target is already running, this is a no-op.
export async function startApp(id, ...args) {
  const entry = APPS[id];
  if (!entry) throw new Error('Unknown app: ' + id);
  if (entry.kind !== 'wallpaper' && entry.kind !== 'saver') {
    throw new Error('startApp only valid for wallpaper/saver: ' + id);
  }
  const mod = await loadApp(id);
  if (entry.isActive(mod)) return mod;
  for (const [otherId, otherEntry] of Object.entries(APPS)) {
    if (otherEntry.kind !== 'wallpaper' && otherEntry.kind !== 'saver') continue;
    if (otherId === id) continue;
    if (!loaded.has(otherId)) continue;
    const otherMod = loaded.get(otherId);
    if (otherEntry.isActive(otherMod)) otherEntry.stop(otherMod);
  }
  entry.start(mod, ...args);
  return mod;
}

// Non-toggling stop. No-op if the app isn't loaded or isn't active.
export function stopApp(id) {
  const entry = APPS[id];
  if (!entry) return;
  if (!loaded.has(id)) return;
  const mod = loaded.get(id);
  if (entry.kind === 'wallpaper' || entry.kind === 'saver') {
    if (entry.isActive(mod)) entry.stop(mod);
  }
}

// id of the currently-active wallpaper OR saver, or null. Used by the
// orchestrator to know what to stop (and to honour the "saver replaces
// wallpaper" rule from the spec).
export function currentVisualId() {
  for (const [id, entry] of Object.entries(APPS)) {
    if (entry.kind !== 'wallpaper' && entry.kind !== 'saver') continue;
    if (!loaded.has(id)) continue;
    if (entry.isActive(loaded.get(id))) return id;
  }
  return null;
}

// All ids eligible for the screensaver pool. Both wallpapers and saver-
// only entries are pickable; only `windowed` is excluded.
export function eligibleSaverIds() {
  return Object.entries(APPS)
    .filter(([, entry]) => entry.kind === 'wallpaper' || entry.kind === 'saver')
    .map(([id]) => id);
}
```

- [ ] **Step 4: Verify in browser**

Reload. In DevTools:

```js
const r = await import('/js/app-registry.js');
r.eligibleSaverIds();            // → ["snake", "matrix", "conway", "snow", ...]  (≥9 entries)
r.currentVisualId();              // → null
await r.startApp('matrix');       // matrix wallpaper starts behind windows
r.currentVisualId();              // → "matrix"
await r.startApp('conway');       // matrix stops, conway starts (mutual exclusion)
r.currentVisualId();              // → "conway"
r.stopApp('conway');              // stops; desktop quiet again
r.currentVisualId();              // → null
```

- [ ] **Step 5: Commit**

```bash
git add js/app-registry.js
git commit -m "feat(savers): registry saver kind + start/stop helpers"
```

---

## Task 4: Orchestrator — idle timer, activation, dismiss-on-any-input

**Files:**
- Create: `js/screensaver-orchestrator.js`
- Modify: `js/main.js`

This task delivers a working screensaver using the existing wallpapers as the pool. Lock prompt, persistence, new visuals, and config UI come later. ESC and any other input dismiss immediately.

- [ ] **Step 1: Create the orchestrator with idle + activation logic**

Create `js/screensaver-orchestrator.js`:

```js
// Screen saver orchestrator. Tracks user idle, picks a saver from the
// enabled pool when idle fires, and runs the takeover (canvas-grid
// saver mode + body.saver-active class + #saver-backdrop element).
//
// This first cut: any input dismisses immediately. The CRT lock prompt
// is added in a later task (it sits in front of the saver visual; ESC
// will still always dismiss directly).
//
// Config persistence and the saver-config window are also added later.
// For now the defaults are hard-coded module constants.

import {
  startApp,
  stopApp,
  currentVisualId,
  eligibleSaverIds,
} from './app-registry.js';
import {
  enterSaverMode,
  exitSaverMode,
} from './canvas-grid.js';
import { pushHandler } from './keyboard.js';

// ── Tunables ─────────────────────────────────────────────────────────
const DEFAULT_TIMEOUT_SEC   = 120;
const POINTERMOVE_THRESHOLD = 5;     // px cumulative before "real" input
const BACKDROP_FADE_MS      = 200;   // matches CSS transition
// ─────────────────────────────────────────────────────────────────────

let state = {
  timeoutSec: DEFAULT_TIMEOUT_SEC,
  enabled: {},          // { [saverId]: boolean }; filled at init from registry
  idleTimer: null,
  active: false,
  activeId: null,
  isPreview: false,
  movedSincePicked: 0,  // for pointermove threshold during active mode
  keyHandlerOff: null,
};

let backdrop = null;

function ensureBackdrop() {
  if (backdrop) return backdrop;
  backdrop = document.createElement('div');
  backdrop.id = 'saver-backdrop';
  document.body.appendChild(backdrop);
  return backdrop;
}

function defaultsEnabledMap() {
  const map = {};
  for (const id of eligibleSaverIds()) map[id] = true;
  return map;
}

function activeEligibleIds() {
  const all = eligibleSaverIds();
  return all.filter(id => state.enabled[id] !== false); // unknown → enabled
}

function pickRandomSaver() {
  const pool = activeEligibleIds();
  if (pool.length === 0) return null;
  return pool[Math.floor(Math.random() * pool.length)];
}

function clearIdleTimer() {
  if (state.idleTimer) { clearTimeout(state.idleTimer); state.idleTimer = null; }
}

function armIdleTimer() {
  clearIdleTimer();
  if (state.active) return;
  if (state.timeoutSec == null) return;            // "Never"
  if (activeEligibleIds().length === 0) return;    // empty pool
  if (document.hidden) return;                     // visibility handler re-arms
  state.idleTimer = setTimeout(onIdleFired, state.timeoutSec * 1000);
}

async function activate(targetId, { isPreview = false } = {}) {
  if (state.active) return;
  const id = targetId || pickRandomSaver();
  if (!id) return;

  // Spec: saver replaces wallpaper. Stop any visual that's already running.
  const cur = currentVisualId();
  if (cur && cur !== id) stopApp(cur);

  state.active = true;
  state.activeId = id;
  state.isPreview = isPreview;
  state.movedSincePicked = 0;

  ensureBackdrop();
  enterSaverMode();
  document.body.classList.add('saver-active');

  // ESC dismisses directly. (Other input handled by the pointer/wheel/touch
  // listeners installed by initScreensaver; they call `dismiss()` directly.)
  state.keyHandlerOff = pushHandler('screensaver', (e) => {
    if (e.key === 'Escape') { dismiss(); return true; }
    // Any other key during saver = also dismiss (the lock prompt is added
    // in a later task; for now keys behave like any input).
    dismiss();
    return true;
  });

  try {
    await startApp(id);
  } catch (err) {
    console.error('[screensaver] failed to start', id, err);
    dismiss();
  }
}

function dismiss() {
  if (!state.active) return;
  const wasPreview = state.isPreview;
  const id = state.activeId;
  if (state.keyHandlerOff) { state.keyHandlerOff(); state.keyHandlerOff = null; }
  if (id) stopApp(id);
  document.body.classList.remove('saver-active');
  exitSaverMode();
  state.active = false;
  state.activeId = null;
  state.isPreview = false;
  state.movedSincePicked = 0;

  if (wasPreview) {
    // Reopen the saver config window. Lazy import to avoid a hard
    // dependency before that app exists.
    import('./apps/saver-config/index.js')
      .then((m) => m.showSaverConfig && m.showSaverConfig())
      .catch(() => { /* config app may not be installed yet */ });
  }

  armIdleTimer();
}

function onIdleFired() {
  state.idleTimer = null;
  activate(null, { isPreview: false });
}

function onInput(kind, e) {
  if (state.active) {
    if (kind === 'pointermove') {
      // Suppress trackpad twitch via cumulative-delta threshold from
      // saver start. Real intent crosses the threshold quickly.
      const dx = e.movementX || 0;
      const dy = e.movementY || 0;
      state.movedSincePicked += Math.abs(dx) + Math.abs(dy);
      if (state.movedSincePicked < POINTERMOVE_THRESHOLD) return;
    }
    dismiss();
    return;
  }
  armIdleTimer();
}

function installInputListeners() {
  const opts = { capture: true, passive: true };
  window.addEventListener('pointermove', (e) => onInput('pointermove', e), opts);
  window.addEventListener('pointerdown', (e) => onInput('pointerdown', e), opts);
  window.addEventListener('wheel',       (e) => onInput('wheel', e),       opts);
  window.addEventListener('touchstart',  (e) => onInput('touchstart', e),  opts);
  // keydown is handled via the keyboard broker when active; while idle,
  // a keydown should just reset the idle timer.
  window.addEventListener('keydown', (e) => {
    if (state.active) return; // broker handles this case
    onInput('keydown', e);
  }, opts);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearIdleTimer();
    } else {
      armIdleTimer();
    }
  });
}

// ── Public API ───────────────────────────────────────────────────────

export function initScreensaver() {
  state.enabled = defaultsEnabledMap();
  installInputListeners();
  armIdleTimer();
}

export function getConfig() {
  return {
    timeoutSec: state.timeoutSec,
    enabled: { ...state.enabled },
  };
}

export function setConfig(partial) {
  if (partial.timeoutSec !== undefined) state.timeoutSec = partial.timeoutSec;
  if (partial.enabled) {
    for (const [id, on] of Object.entries(partial.enabled)) state.enabled[id] = on;
  }
  armIdleTimer();
}

export function previewSaver(id) {
  if (state.active) return;
  activate(id, { isPreview: true });
}

export function isSaverActive() { return state.active; }
```

- [ ] **Step 2: Wire `initScreensaver` into the boot sequence**

Open `js/main.js`. Near the bottom (after the existing `initScramble()` line) add:

```js
import { initScreensaver } from './screensaver-orchestrator.js';
// …other imports above…

// (at the bottom, alongside the other init* calls)
initScreensaver();
```

The exact placement: add the import next to the other top-of-file imports and call `initScreensaver()` on the line directly after `initScramble();`.

- [ ] **Step 3: Verify in browser**

Reload. The default timeout is 120 s — too long to wait for verification. Temporarily lower it from the console:

```js
const o = await import('/js/screensaver-orchestrator.js');
o.setConfig({ timeoutSec: 5 });
// don't touch mouse/keyboard for 5 seconds…
```

Expected:
- After ~5 s of true idle: the screen fades to black (backdrop) and a random existing wallpaper starts (Matrix, Conway, Snow, etc.).
- Any input (mouse move past ~5 px, click, key, scroll) dismisses immediately. ESC dismisses. The backdrop fades out. Windows return.
- A second period of inactivity activates again with a different (or same, random) saver.
- `o.isSaverActive()` returns `true` while active.

Edge checks:
- Switch to another tab while idle countdown is running, wait, return. Timer should pause (`document.hidden`) and re-arm on focus.
- With `o.setConfig({ timeoutSec: null })`: saver should never fire. `o.previewSaver('snake')` should still work.

- [ ] **Step 4: Commit**

```bash
git add js/screensaver-orchestrator.js js/main.js
git commit -m "feat(savers): idle orchestrator + activation + dismiss"
```

---

## Task 5: Config persistence to localStorage

**Files:**
- Modify: `js/screensaver-orchestrator.js`

- [ ] **Step 1: Add load/save and call them at init / on change**

Open `js/screensaver-orchestrator.js`. Add a constant near the top tunables:

```js
const STORAGE_KEY = 'cb.saver';
```

Add load/save helpers near the other internal helpers (e.g., right above `armIdleTimer`):

```js
function loadConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    return parsed;
  } catch (e) {
    return null;
  }
}

function saveConfig() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      timeoutSec: state.timeoutSec,
      enabled: state.enabled,
    }));
  } catch (e) {
    // quota / private mode — non-fatal
  }
}
```

Update `initScreensaver` to merge stored config over defaults:

```js
export function initScreensaver() {
  state.enabled = defaultsEnabledMap();
  const stored = loadConfig();
  if (stored) {
    if (stored.timeoutSec !== undefined) state.timeoutSec = stored.timeoutSec;
    if (stored.enabled && typeof stored.enabled === 'object') {
      // Only adopt entries whose ids are still in the registry; unknown
      // ids from older versions get dropped silently.
      const known = new Set(eligibleSaverIds());
      for (const [id, on] of Object.entries(stored.enabled)) {
        if (known.has(id)) state.enabled[id] = !!on;
      }
    }
  }
  installInputListeners();
  armIdleTimer();
}
```

Update `setConfig` to persist:

```js
export function setConfig(partial) {
  if (partial.timeoutSec !== undefined) state.timeoutSec = partial.timeoutSec;
  if (partial.enabled) {
    for (const [id, on] of Object.entries(partial.enabled)) state.enabled[id] = on;
  }
  saveConfig();
  armIdleTimer();
}
```

- [ ] **Step 2: Verify in browser**

Reload. In DevTools:

```js
const o = await import('/js/screensaver-orchestrator.js');
o.setConfig({ timeoutSec: 5, enabled: { matrix: false } });
JSON.parse(localStorage.getItem('cb.saver'));
// → { timeoutSec: 5, enabled: { matrix: false, ... } }
```

Hard-reload (Cmd-Shift-R). In DevTools:

```js
const o = await import('/js/screensaver-orchestrator.js');
o.getConfig();
// → timeoutSec: 5 still, matrix: false still
```

Reset:

```js
localStorage.removeItem('cb.saver');
location.reload();
```

- [ ] **Step 3: Commit**

```bash
git add js/screensaver-orchestrator.js
git commit -m "feat(savers): persist orchestrator config to localStorage"
```

---

## Task 6: New saver visual — Bouncing logo

**Files:**
- Create: `js/apps/bouncing-logo/index.js`
- Modify: `js/app-registry.js`

- [ ] **Step 1: Create the bouncing logo module**

Create `js/apps/bouncing-logo/index.js`:

```js
// Saver-only visual. DVD-bouncer treatment of "/dev/codebutler" against
// the desktop black. Registers a canvas-grid layer; positions snap to
// the 10 px blueprint cell each frame so the motion reads as pixel art
// rather than smooth scrolling.

import { registerLayer } from '../../canvas-grid.js';

const TEXT = '/dev/codebutler';
const FONT_PX = 64;
const SPEED = 80;            // px/sec on both axes
const FLASH_MS = 220;        // corner-hit flash
const COLORS = [
  [120, 200, 255],
  [180, 140, 255],
  [255, 180, 120],
  [120, 255, 200],
  [255, 220, 120],
  [255, 140, 200],
];

let active = false;
let unregister = null;
let pos = null;              // { x, y, vx, vy, colorIdx }
let flashUntil = 0;

export function startBouncingLogo() {
  if (active) return;
  active = true;
  pos = {
    x: 100, y: 100,
    vx: SPEED * (Math.random() < 0.5 ? -1 : 1),
    vy: SPEED * (Math.random() < 0.5 ? -1 : 1),
    colorIdx: 0,
  };
  flashUntil = 0;
  unregister = registerLayer(draw);
}

export function stopBouncingLogo() {
  if (!active) return;
  active = false;
  if (unregister) { unregister(); unregister = null; }
  pos = null;
}

export function isBouncingLogoActive() { return active; }

function draw({ ctx, dt, W, H, CELL }) {
  if (!pos) return;

  ctx.font = `${FONT_PX}px Workbench, "Bitcount Single Ink", "Share Tech Mono", monospace`;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  const w = ctx.measureText(TEXT).width;
  const h = FONT_PX * 1.2;

  pos.x += pos.vx * dt;
  pos.y += pos.vy * dt;

  let hitH = false, hitV = false;
  if (pos.x < 0) { pos.x = 0; pos.vx = Math.abs(pos.vx); hitH = true; }
  if (pos.x + w > W) { pos.x = W - w; pos.vx = -Math.abs(pos.vx); hitH = true; }
  if (pos.y < 0) { pos.y = 0; pos.vy = Math.abs(pos.vy); hitV = true; }
  if (pos.y + h > H) { pos.y = H - h; pos.vy = -Math.abs(pos.vy); hitV = true; }
  if (hitH || hitV) pos.colorIdx = (pos.colorIdx + 1) % COLORS.length;
  if (hitH && hitV) flashUntil = performance.now() + FLASH_MS;

  const sx = Math.round(pos.x / CELL) * CELL;
  const sy = Math.round(pos.y / CELL) * CELL;

  const c = COLORS[pos.colorIdx];
  ctx.fillStyle = `rgb(${c[0]},${c[1]},${c[2]})`;
  ctx.shadowColor = ctx.fillStyle;
  ctx.shadowBlur = 12;
  ctx.fillText(TEXT, sx, sy);
  ctx.shadowBlur = 0;

  const now = performance.now();
  if (now < flashUntil) {
    const a = (flashUntil - now) / FLASH_MS;
    ctx.fillStyle = `rgba(255,255,255,${a * 0.8})`;
    ctx.fillRect(0, 0, W, H);
  }
}
```

- [ ] **Step 2: Register the saver in the app registry**

Open `js/app-registry.js`. Find the end of the wallpaper entries (after the `mandelbrot` entry, before the closing brace of `APPS`). Insert the saver-only entries:

```js
  // ── Saver-only visuals ───────────────────────────────────────────────
  // kind: 'saver' is hidden from the desktop right-click menu (the menu
  // only iterates 'windowed' and 'wallpaper' kinds). These show up only
  // inside the Saver config window.
  'bouncing-logo': {
    label: 'Bouncing Logo',
    kind: 'saver',
    module: () => import('./apps/bouncing-logo/index.js'),
    start: (m) => m.startBouncingLogo(),
    stop:  (m) => m.stopBouncingLogo(),
    isActive: (m) => m.isBouncingLogoActive(),
  },
```

- [ ] **Step 3: Verify in browser**

Reload. In DevTools:

```js
const r = await import('/js/app-registry.js');
r.eligibleSaverIds().includes('bouncing-logo');   // → true
const o = await import('/js/screensaver-orchestrator.js');
o.previewSaver('bouncing-logo');
```

Expected:
- Screen fades to black; "/dev/codebutler" text bounces around the viewport, colors cycling on each wall hit.
- Corner hits flash the screen briefly white.
- Press ESC to dismiss.

Also confirm it does NOT appear in the desktop right-click menu (right-click the desktop and scan the LIVE WALLPAPERS list).

- [ ] **Step 4: Commit**

```bash
git add js/apps/bouncing-logo/index.js js/app-registry.js
git commit -m "feat(savers): bouncing /dev/codebutler logo saver"
```

---

## Task 7: New saver visual — Starfield

**Files:**
- Create: `js/apps/starfield/index.js`
- Modify: `js/app-registry.js`

- [ ] **Step 1: Create the starfield module**

Create `js/apps/starfield/index.js`:

```js
// Saver-only visual. Classic warp starfield — stars stream outward from
// the centre of the viewport. Stars carry an angle and a depth ∈ (0, 1];
// each frame we step depth toward 0 and project to (x, y) via the inverse-
// depth perspective trick. Position is snapped to the 10 px blueprint
// grid so the rendering reads as the same pixel-art idiom as the rest of
// the desktop.

import { registerLayer } from '../../canvas-grid.js';

const STAR_COUNT = 220;
const SPEED      = 0.45;     // depth units / sec (smaller = slower warp)
const COLOR      = [180, 220, 255];

let active = false;
let unregister = null;
let stars = null;

export function startStarfield() {
  if (active) return;
  active = true;
  stars = Array.from({ length: STAR_COUNT }, () => spawnStar(true));
  unregister = registerLayer(draw);
}

export function stopStarfield() {
  if (!active) return;
  active = false;
  if (unregister) { unregister(); unregister = null; }
  stars = null;
}

export function isStarfieldActive() { return active; }

function spawnStar(initial = false) {
  return {
    angle: Math.random() * Math.PI * 2,
    depth: initial ? Math.random() : 1.0,
    // Per-star random radial-offset constant so different stars sweep
    // out separate trajectories instead of all sharing a single radius.
    speed: 1 + Math.random() * 0.6,
  };
}

function draw({ ctx, dt, W, H, CELL }) {
  if (!stars) return;
  const cx = W / 2;
  const cy = H / 2;
  const maxR = Math.hypot(W, H) / 2;

  ctx.fillStyle = `rgb(${COLOR[0]},${COLOR[1]},${COLOR[2]})`;

  for (let i = 0; i < stars.length; i++) {
    const s = stars[i];
    s.depth -= SPEED * s.speed * dt;
    if (s.depth <= 0.02) {
      stars[i] = spawnStar(false);
      continue;
    }

    const r = (1 - s.depth) * maxR;
    const x = cx + Math.cos(s.angle) * r;
    const y = cy + Math.sin(s.angle) * r;

    if (x < 0 || x > W || y < 0 || y > H) {
      stars[i] = spawnStar(false);
      continue;
    }

    // Pixel-art snap. Closer (small depth) stars render slightly bigger
    // so the warp reads as 3D.
    const size = s.depth < 0.2 ? CELL : (s.depth < 0.5 ? Math.max(2, CELL - 4) : 2);
    const sx = Math.round(x / CELL) * CELL;
    const sy = Math.round(y / CELL) * CELL;
    const alpha = 0.4 + (1 - s.depth) * 0.6;
    ctx.globalAlpha = alpha;
    ctx.fillRect(sx, sy, size, size);
  }
  ctx.globalAlpha = 1;
}
```

- [ ] **Step 2: Register in the app registry**

Open `js/app-registry.js`. Add right below the `bouncing-logo` entry:

```js
  starfield: {
    label: 'Starfield',
    kind: 'saver',
    module: () => import('./apps/starfield/index.js'),
    start: (m) => m.startStarfield(),
    stop:  (m) => m.stopStarfield(),
    isActive: (m) => m.isStarfieldActive(),
  },
```

- [ ] **Step 3: Verify in browser**

Reload. In DevTools:

```js
const o = await import('/js/screensaver-orchestrator.js');
o.previewSaver('starfield');
```

Expected:
- Black screen, white-ish stars warp outward from the centre. Center is sparse, edges get the streaks.
- ESC dismisses.
- Not visible in the desktop right-click LIVE WALLPAPERS list.

- [ ] **Step 4: Commit**

```bash
git add js/apps/starfield/index.js js/app-registry.js
git commit -m "feat(savers): starfield warp saver"
```

---

## Task 8: Lock prompt — DOM, show/hide, ESC bypass

**Files:**
- Modify: `js/screensaver-orchestrator.js`

This task changes dismissal: instead of any input dismissing immediately, input now fades in the CRT lock prompt. ESC continues to bypass it directly. Easter-egg passwords and rejection escalation come in the next task; for now Enter on an empty input just dismisses.

- [ ] **Step 1: Add lock-prompt DOM construction**

Open `js/screensaver-orchestrator.js`. Add near the other module-level state declarations:

```js
let lock = null;          // { root, input, rejectEl } — built lazily
let lockVisible = false;
let lockReHideTimer = null;
const LOCK_REHIDE_MS = 30000;  // hide lock prompt after 30 s of further idle
```

Add a builder helper near the other helpers (e.g., right after `ensureBackdrop`):

```js
function ensureLock() {
  if (lock) return lock;
  const root = document.createElement('div');
  root.id = 'saver-lock';

  const prompt = document.createElement('div');
  prompt.className = 'saver-prompt';
  prompt.textContent = 'eric@codebutler:~ $ unlock --password';
  root.appendChild(prompt);

  const line = document.createElement('div');
  line.className = 'saver-line';
  const label = document.createElement('span');
  label.className = 'saver-label';
  label.textContent = 'password:';
  const input = document.createElement('input');
  input.type = 'password';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('aria-label', 'unlock password');
  line.appendChild(label);
  line.appendChild(input);
  root.appendChild(line);

  const rejectEl = document.createElement('div');
  rejectEl.className = 'saver-reject';
  root.appendChild(rejectEl);

  const hint = document.createElement('div');
  hint.className = 'saver-hint';
  hint.textContent = '(press Escape to dismiss)';
  root.appendChild(hint);

  document.body.appendChild(root);

  // Capture submit; for this task, any password just dismisses.
  // Passwords + rejection are added in the next task.
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      dismiss();
    }
    // Escape is handled by the broker handler in `activate()`; no need
    // to listen for it here.
  });

  lock = { root, input, rejectEl };
  return lock;
}

function showLock() {
  if (lockVisible) return;
  const l = ensureLock();
  l.rejectEl.textContent = '';
  l.input.value = '';
  l.root.classList.add('visible');
  lockVisible = true;
  // Defer focus so the fade-in transition starts before focus
  setTimeout(() => l.input.focus(), 30);
  scheduleLockReHide();
}

function hideLock() {
  if (!lockVisible || !lock) return;
  lock.root.classList.remove('visible');
  lock.input.blur();
  lockVisible = false;
  clearLockReHide();
}

function clearLockReHide() {
  if (lockReHideTimer) { clearTimeout(lockReHideTimer); lockReHideTimer = null; }
}

function scheduleLockReHide() {
  clearLockReHide();
  lockReHideTimer = setTimeout(hideLock, LOCK_REHIDE_MS);
}
```

- [ ] **Step 2: Route input through the lock prompt instead of direct dismiss**

Replace the `onInput` function with the lock-aware version:

```js
function onInput(kind, e) {
  if (state.active) {
    if (kind === 'pointermove') {
      const dx = e.movementX || 0;
      const dy = e.movementY || 0;
      state.movedSincePicked += Math.abs(dx) + Math.abs(dy);
      if (state.movedSincePicked < POINTERMOVE_THRESHOLD) return;
    }
    if (!lockVisible) showLock();
    else scheduleLockReHide(); // re-arm re-hide while user is futzing
    return;
  }
  armIdleTimer();
}
```

Update the keyboard broker handler inside `activate()` so it still bypasses on ESC but no longer dismisses on other keys (those now go to the lock input):

```js
  state.keyHandlerOff = pushHandler('screensaver', (e) => {
    if (e.key === 'Escape') { dismiss(); return true; }
    // Show the lock on first keystroke; let the key fall through so the
    // first character lands in the input. Return false (don't consume).
    if (!lockVisible) showLock();
    else scheduleLockReHide();
    return false;
  });
```

Update `dismiss()` to also hide the lock cleanly:

```js
function dismiss() {
  if (!state.active) return;
  const wasPreview = state.isPreview;
  const id = state.activeId;
  hideLock();
  if (state.keyHandlerOff) { state.keyHandlerOff(); state.keyHandlerOff = null; }
  if (id) stopApp(id);
  document.body.classList.remove('saver-active');
  exitSaverMode();
  state.active = false;
  state.activeId = null;
  state.isPreview = false;
  state.movedSincePicked = 0;

  if (wasPreview) {
    import('./apps/saver-config/index.js')
      .then((m) => m.showSaverConfig && m.showSaverConfig())
      .catch(() => { });
  }

  armIdleTimer();
}
```

- [ ] **Step 3: Verify in browser**

Reload. Console:

```js
const o = await import('/js/screensaver-orchestrator.js');
o.setConfig({ timeoutSec: 3 });
```

Sit idle for ~3 s. After saver appears, try:
- **Move the mouse a lot** → lock prompt fades in, input focused, cursor blinking. Saver visual continues underneath.
- **Type some letters** → they appear as dots in the input.
- **Press Enter** → saver dismisses, backdrop fades out, returns to desktop.
- **Re-trigger saver, press Escape inside the lock prompt** → immediate dismiss without typing anything.
- **Re-trigger saver, ignore the prompt for ~30 s** → lock prompt fades back out while saver keeps running. Move again → lock fades in again.

- [ ] **Step 4: Commit**

```bash
git add js/screensaver-orchestrator.js
git commit -m "feat(savers): CRT lock prompt with ESC bypass + re-hide"
```

---

## Task 9: Easter-egg passwords + mini-effects + rejection escalation

**Files:**
- Modify: `js/screensaver-orchestrator.js`

- [ ] **Step 1: Add password + rejection tables**

Open `js/screensaver-orchestrator.js`. Add near the top tunables block:

```js
// Easter-egg passwords. Match is case-insensitive. Each effect runs a
// short ≤1.5 s animation and then dismisses. To add a new password,
// append an entry — no other change needed.
const PASSWORDS = {
  swordfish:   { effect: 'flash',     duration: 250 },
  joshua:      { effect: 'type',      text: 'SHALL WE PLAY A GAME?', duration: 1400 },
  hunter2:     { effect: 'redact',    duration: 700 },
  xyzzy:       { effect: 'message',   text: 'Nothing happens.',       duration: 900 },
  '0451':      { effect: 'message',   text: '→ access granted',        duration: 800 },
  codebutler:  { effect: 'flash',     duration: 350 },
  firesheep:   { effect: 'message',   text: '🐑 baa',                  duration: 800 },
  farebot:     { effect: 'message',   text: '*beep* CHARLIECARD',     duration: 800 },
  tapchat:     { effect: 'message',   text: '* you have joined #ops', duration: 900 },
  letmein:     { effect: 'message',   text: '🙄  fine.',               duration: 800 },
};

const REJECTIONS = [
  'Nope.',
  'Wrong.',
  'Try again.',
  'Cold.',
  'Still cold.',
  'Colder.',
  "That's not it.",
  "You're guessing now.",
  "Are you Eric? You don't sound like Eric.",
  'Look, I have all night.',
  'This is getting embarrassing.',
  "Have you tried 'swordfish'?",
  'Have you tried not being wrong?',
  'OK new strategy: press Escape.',
  'Seriously. Escape.',
  'Fine. Have it your way.',
];
```

- [ ] **Step 2: Track rejection count, replace the Enter handler**

Add to the top-of-file state block:

```js
let rejectionCount = 0;
```

Reset it in `dismiss()` (just before the `armIdleTimer()` call near the end):

```js
  rejectionCount = 0;
```

Replace the `input.addEventListener('keydown', ...)` block inside `ensureLock()` with the password-aware version:

```js
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const guess = input.value.trim().toLowerCase();
    const entry = PASSWORDS[guess];
    if (entry) {
      runMiniEffect(entry, () => dismiss());
    } else {
      onRejection();
    }
  });
```

Add the rejection + mini-effect helpers near the lock helpers:

```js
function onRejection() {
  if (!lock) return;
  lock.rejectEl.textContent = REJECTIONS[rejectionCount % REJECTIONS.length];
  rejectionCount++;
  lock.input.value = '';
  scheduleLockReHide();
}

// Mini-effect runners. Each variant briefly mutates the lock prompt
// (or paints a one-shot overlay), then calls onDone(). All run for
// at most ~1.5 s.
function runMiniEffect(entry, onDone) {
  if (!lock) { onDone(); return; }
  const { effect, text, duration } = entry;
  // Disable further input while the effect plays.
  lock.input.disabled = true;
  clearLockReHide();

  switch (effect) {
    case 'flash': {
      const flash = document.createElement('div');
      flash.style.cssText =
        'position:fixed;inset:0;background:#fff;z-index:10000;' +
        'pointer-events:none;opacity:0.85;transition:opacity ' + duration + 'ms ease;';
      document.body.appendChild(flash);
      requestAnimationFrame(() => { flash.style.opacity = '0'; });
      setTimeout(() => { flash.remove(); onDone(); }, duration);
      break;
    }
    case 'message': {
      lock.rejectEl.style.color = '#9f9';
      lock.rejectEl.style.textShadow = '0 0 6px rgba(130, 255, 130, 0.5)';
      lock.rejectEl.textContent = text;
      setTimeout(() => {
        lock.rejectEl.style.color = '';
        lock.rejectEl.style.textShadow = '';
        onDone();
      }, duration);
      break;
    }
    case 'type': {
      lock.rejectEl.style.color = '#9cf';
      lock.rejectEl.style.textShadow = '0 0 6px rgba(120, 200, 255, 0.5)';
      const chars = text.split('');
      let i = 0;
      lock.rejectEl.textContent = '';
      const stepMs = Math.max(20, Math.floor((duration - 200) / chars.length));
      const id = setInterval(() => {
        if (i >= chars.length) {
          clearInterval(id);
          setTimeout(() => {
            lock.rejectEl.style.color = '';
            lock.rejectEl.style.textShadow = '';
            onDone();
          }, 250);
          return;
        }
        lock.rejectEl.textContent += chars[i++];
      }, stepMs);
      break;
    }
    case 'redact': {
      // Replace input with stars to "leak" the password back, then dismiss.
      lock.input.type = 'text';
      lock.input.value = '*'.repeat(Math.max(7, lock.input.value.length));
      setTimeout(() => {
        lock.input.type = 'password';
        onDone();
      }, duration);
      break;
    }
    default: {
      onDone();
    }
  }
}
```

Also make sure `lock.input.disabled` is reset when the lock is shown again. Update `showLock` to reset it:

```js
function showLock() {
  if (lockVisible) return;
  const l = ensureLock();
  l.rejectEl.textContent = '';
  l.input.value = '';
  l.input.disabled = false;
  l.input.type = 'password';
  l.root.classList.add('visible');
  lockVisible = true;
  setTimeout(() => l.input.focus(), 30);
  scheduleLockReHide();
}
```

- [ ] **Step 2.5: Save and restore prior focus across activation**

Spec edge case: focus should return to whatever element was focused before the saver took over.

Add a state field near the others in `state = { … }`:

```js
  priorFocus: null,
```

Inside `activate()`, capture the focused element right before `state.active = true`:

```js
  state.priorFocus = (document.activeElement && document.activeElement !== document.body)
    ? document.activeElement
    : null;
```

Inside `dismiss()`, after `armIdleTimer()`, restore it:

```js
  const restoreTarget = state.priorFocus;
  state.priorFocus = null;
  if (restoreTarget && restoreTarget.isConnected && typeof restoreTarget.focus === 'function') {
    try { restoreTarget.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  }
```

- [ ] **Step 3: Verify in browser**

Reload. Trigger saver (`o.setConfig({ timeoutSec: 3 })` + idle). Then:

- Type a wrong password → red rejection line under the input; counter increments. Each subsequent wrong attempt shows the next rejection in order.
- Type `swordfish` + Enter → white flash, then dismiss.
- Re-trigger saver. Type `joshua` + Enter → "SHALL WE PLAY A GAME?" types out in cyan, then dismiss.
- Re-trigger, type `hunter2` + Enter → input briefly switches to `*******`, then dismiss.
- Re-trigger, type 16 wrong guesses in a row → the 17th rejection line is the same as the 1st (loops).
- ESC inside the lock continues to dismiss instantly.

- [ ] **Step 4: Commit**

```bash
git add js/screensaver-orchestrator.js
git commit -m "feat(savers): easter-egg passwords + mini-effects + escalation"
```

---

## Task 10: Saver config window

**Files:**
- Create: `js/apps/saver-config/index.js`
- Modify: `js/app-registry.js`

- [ ] **Step 1: Create the saver-config app**

Create `js/apps/saver-config/index.js`:

```js
// Saver configuration window. Lists every entry from the registry whose
// kind is 'wallpaper' or 'saver', with a checkbox for inclusion in the
// idle pool, a timeout selector, and a Preview button.
//
// Config reads/writes flow through the orchestrator
// (`getConfig` / `setConfig` / `previewSaver`), which owns persistence
// to localStorage — this window is just a view onto orchestrator state.

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../dock.js';
import { APPS, eligibleSaverIds } from '../../app-registry.js';
import {
  getConfig,
  setConfig,
  previewSaver,
} from '../../screensaver-orchestrator.js';

const TIMEOUT_OPTIONS = [
  [15,   '15 seconds'],
  [30,   '30 seconds'],
  [60,   '1 minute'],
  [120,  '2 minutes'],
  [300,  '5 minutes'],
  [600,  '10 minutes'],
  [1800, '30 minutes'],
  [null, 'Never'],
];

let win = null;
let _mounted = false;
let currentSelectedId = null;

export function isSaverConfigVisible() {
  return !!(win && !win.classList.contains('minimized'));
}

function ensureMounted() {
  if (_mounted) return;
  _mounted = true;
  win = mountApp({
    title: 'Saver',
    minimized: true,
    noResize: true,
    body: buildBody,
  });
}

export function showSaverConfig() {
  ensureMounted();
  refresh();
  showWindowGroup(win);
}

export function hideSaverConfig() {
  if (win) hideWindowGroup(win);
}

function buildBody() {
  const root = document.createElement('div');
  root.className = 'saver-config-body';

  // Timeout row
  const timeoutRow = document.createElement('div');
  timeoutRow.className = 'row';
  const tLabel = document.createElement('span');
  tLabel.textContent = 'Idle timeout';
  const tSel = document.createElement('select');
  tSel.id = 'saver-timeout-sel';
  for (const [val, label] of TIMEOUT_OPTIONS) {
    const opt = document.createElement('option');
    opt.value = val == null ? 'null' : String(val);
    opt.textContent = label;
    tSel.appendChild(opt);
  }
  tSel.addEventListener('change', () => {
    const raw = tSel.value;
    setConfig({ timeoutSec: raw === 'null' ? null : Number(raw) });
  });
  timeoutRow.appendChild(tLabel);
  timeoutRow.appendChild(tSel);
  root.appendChild(timeoutRow);

  // Pool list
  const pool = document.createElement('div');
  pool.className = 'pool';
  pool.id = 'saver-pool';
  root.appendChild(pool);

  // Empty-pool hint
  const emptyHint = document.createElement('div');
  emptyHint.className = 'empty-hint';
  emptyHint.id = 'saver-empty-hint';
  emptyHint.textContent = 'Enable at least one saver.';
  emptyHint.style.display = 'none';
  root.appendChild(emptyHint);

  // Preview button row
  const previewRow = document.createElement('div');
  previewRow.className = 'row';
  const previewBtn = document.createElement('button');
  previewBtn.id = 'saver-preview-btn';
  previewBtn.textContent = 'Preview';
  previewBtn.addEventListener('click', () => {
    if (!currentSelectedId) return;
    hideSaverConfig();
    previewSaver(currentSelectedId);
  });
  previewRow.appendChild(previewBtn);
  root.appendChild(previewRow);

  return root;
}

function refresh() {
  if (!win) return;
  const cfg = getConfig();

  const tSel = win.querySelector('#saver-timeout-sel');
  tSel.value = cfg.timeoutSec == null ? 'null' : String(cfg.timeoutSec);

  const pool = win.querySelector('#saver-pool');
  // Clear existing rows without touching innerHTML.
  while (pool.firstChild) pool.removeChild(pool.firstChild);

  const ids = eligibleSaverIds();
  ids.sort((a, b) => APPS[a].label.localeCompare(APPS[b].label));
  let firstEnabled = null;
  for (const id of ids) {
    const label = document.createElement('label');
    label.className = 'saver-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = cfg.enabled[id] !== false;
    cb.addEventListener('change', () => {
      setConfig({ enabled: { [id]: cb.checked } });
      updateEmptyHint();
    });
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'saver-preview-sel';
    radio.value = id;
    radio.addEventListener('change', () => {
      if (radio.checked) currentSelectedId = id;
    });
    const text = document.createElement('span');
    text.textContent = APPS[id].label;
    label.appendChild(cb);
    label.appendChild(radio);
    label.appendChild(text);
    pool.appendChild(label);

    if (cb.checked && firstEnabled == null) firstEnabled = { id, radio };
  }
  if (firstEnabled) {
    firstEnabled.radio.checked = true;
    currentSelectedId = firstEnabled.id;
  } else {
    currentSelectedId = null;
  }
  updateEmptyHint();
}

function updateEmptyHint() {
  if (!win) return;
  const cfg = getConfig();
  const anyOn = Object.values(cfg.enabled).some(Boolean);
  win.querySelector('#saver-empty-hint').style.display = anyOn ? 'none' : '';
}
```

- [ ] **Step 2: Register saver-config in the app registry**

Open `js/app-registry.js`. Add an entry near the top of the `APPS` object, alongside the other windowed apps (player/calculator/notes):

```js
  'saver-config': {
    label: 'Saver…',
    kind: 'windowed',
    module: () => import('./apps/saver-config/index.js'),
    show:      (m) => m.showSaverConfig(),
    hide:      (m) => m.hideSaverConfig(),
    isVisible: (m) => m.isSaverConfigVisible(),
  },
```

- [ ] **Step 3: Verify in browser**

Reload. Right-click the desktop. The APPS section now lists "Saver…" alphabetically among Calculator / Notes / Player. Click it.

In the window:
- Pool list shows every eligible saver, alphabetized by label.
- Each row has a checkbox (eligible) and a radio (preview target). All checkboxes are on by default.
- Timeout select reads "2 minutes" by default.
- Uncheck all → red "Enable at least one saver." hint appears. Idle activation should no longer fire.
- Change timeout → reload → setting persists.
- Select Starfield radio + click Preview → window minimises, saver runs. ESC dismisses → saver-config window re-opens (preview-return flow).

- [ ] **Step 4: Commit**

```bash
git add js/apps/saver-config/index.js js/app-registry.js
git commit -m "feat(savers): Saver config window (timeout + pool + Preview)"
```

---

## Final self-review

After implementing every task above, run this self-review checklist against the spec at `docs/superpowers/specs/2026-05-13-screensavers-design.md`:

- [ ] All spec sections have an implementing task:
  - Architecture diagram → Tasks 1-2 (canvas-grid mode + body class + backdrop), Task 4 (orchestrator), Task 8 (#saver-lock).
  - Registry shape → Task 3.
  - Canvas takeover → Tasks 1-2.
  - Lock prompt → Tasks 8-9.
  - Easter-egg passwords table → Task 9.
  - Rejection escalation list (16 lines) → Task 9.
  - New saver visuals (bouncing-logo, starfield) → Tasks 6-7.
  - Saver config window → Task 10.
  - Config schema (`cb.saver`, timeoutSec, enabled) → Task 5 and Task 10.
  - Idle fire → activation flow → Tasks 4 + 8 + 9.
  - Visibility-change pause → Task 4.
  - Lock-prompt re-hide (30 s) → Task 8.
  - Preview returns to config window → Task 10 (preview button + Task 4 `dismiss`).
- [ ] Saver replaces wallpaper rule honoured (orchestrator stops `currentVisualId()` before starting the saver in Task 4).
- [ ] ESC bypass is wired both via the keyboard broker handler installed in `activate()` AND via the input's own keydown handler in `ensureLock()` (Task 8). Double-check both paths still trigger `dismiss()`.
- [ ] Pointermove threshold (5 px) is applied (Task 4) and is NOT bypassed by the lock-prompt path (Task 8 keeps the same `onInput` plumbing).
- [ ] `localStorage` key is exactly `cb.saver` everywhere (Task 5).
- [ ] No saver-only kind entry leaks into the desktop right-click menu (verified in Tasks 6 and 7).
- [ ] Prior focus is captured at activation and restored on dismiss (Task 8 Step 2.5).

---

## Out of scope (defer if mentioned)

- Real authentication / per-user lock.
- Per-saver settings (e.g. star count). Tunables remain module constants.
- Animated thumbnails for the saver-config pool.
- Hot corners or other custom triggers.
- Multi-monitor handling beyond what the desktop already does.
