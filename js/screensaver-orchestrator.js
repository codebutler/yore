// Screen saver orchestrator. Tracks user idle, picks a saver from the
// enabled pool when idle fires, and runs the takeover (canvas-grid
// saver mode + body.saver-active class + #saver-backdrop element).
//
// Any input (key, pointer, wheel, touch) dismisses the saver immediately.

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
import { property as busProperty } from './bus.js';

// Bus property mirroring the active flag. Subscribers fire with
// (next, prev) — initial call carries (false, undefined).
export const TOPIC_SCREENSAVER_ACTIVE = 'cb.screensaver.active';
export const screensaverActive = busProperty(TOPIC_SCREENSAVER_ACTIVE, false);

// ── Tunables ─────────────────────────────────────────────────────────
const DEFAULT_TIMEOUT_SEC   = 120;
const POINTERMOVE_THRESHOLD = 5;     // px cumulative before "real" input
const BACKDROP_FADE_MS      = 200;   // matches CSS transition
const STORAGE_KEY           = 'cb.saver';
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
  priorFocus: null,     // element to refocus after dismiss
};

let backdrop = null;

export function isSaverActive() { return state.active; }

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

  state.priorFocus = (document.activeElement && document.activeElement !== document.body)
    ? document.activeElement
    : null;
  state.active = true;
  state.activeId = id;
  state.isPreview = isPreview;
  state.movedSincePicked = 0;

  ensureBackdrop();
  enterSaverMode();
  document.body.classList.add('saver-active');
  screensaverActive.set(true);

  // Any key dismisses the saver.
  state.keyHandlerOff = pushHandler('screensaver', () => {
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
  screensaverActive.set(false);

  if (wasPreview) {
    // Reopen the saver config window. Lazy import to avoid a hard
    // dependency before that app exists.
    import('./app-registry.js')
      .then((m) => m.openApp('settings-screensaver'))
      .catch(() => { /* config app may not be installed yet */ });
  }

  const restoreTarget = state.priorFocus;
  state.priorFocus = null;
  if (restoreTarget && restoreTarget.isConnected && typeof restoreTarget.focus === 'function') {
    try { restoreTarget.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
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
  saveConfig();
  armIdleTimer();
}

export function previewSaver(id) {
  if (state.active) return;
  activate(id, { isPreview: true });
}

// Fire a specific saver as a proper takeover (backdrop + body class +
// canvas-grid saver mode), same chrome as idle-fire and Lock Screen.
// Used when the user double-clicks a saver entry in the VFS — without
// this the saver paints on top of normal UI instead of replacing it.
export function activateSaver(id) {
  if (state.active) return;
  activate(id, { isPreview: false });
}

// "Lock Screen" — fire the screensaver right now. Same code path as
// idle-fire, just user-triggered. Used by the Start menu and the
// taskbar context menu.
export function lockScreen() {
  if (state.active) return;
  activate(null, { isPreview: false });
}
