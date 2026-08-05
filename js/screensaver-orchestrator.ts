// Screen saver orchestrator — the POLICY layer. Tracks user idle, holds the
// enabled-pool + timeout config, and decides WHEN a saver runs. The actual
// full-screen takeover (backdrop, input capture, dismiss) lives in
// screensaver-runner.js; this just drives it via runSaver()/stopSaver().

import { eligibleSaverIds } from "./app-registry.ts";
import {
  runSaver,
  isSaverActive,
  isInputShielded,
  screensaverActive,
  TOPIC_SCREENSAVER_ACTIVE,
} from "./screensaver-runner.ts";

// Re-export the runtime's surface so existing importers of this module keep
// working (buzz subscribes to screensaverActive; others read the flags).
export { isSaverActive, isInputShielded, screensaverActive, TOPIC_SCREENSAVER_ACTIVE };

// ── Tunables ─────────────────────────────────────────────────────────
const DEFAULT_TIMEOUT_SEC = 120;
const STORAGE_KEY = "yore.saver";
// ─────────────────────────────────────────────────────────────────────

// Headless/automation guard. Two ways the automatic idle-fire is suppressed:
//
//  1. Explicit opt-out — `?saver=0` in the URL, or
//     localStorage["yore.saver.disabled"]="1". Works in ANY browser, driven or
//     not; this is what an agent/manual session uses to be sure the saver can
//     never take over mid-run.
//  2. Automatic — Playwright/Puppeteer/Selenium set `navigator.webdriver`, so
//     a driven browser is suppressed by default (visual-regression runs, CI
//     screenshots) where the saver would otherwise take over the desktop after
//     DEFAULT_TIMEOUT_SEC of no synthetic input.
//
// Only the AUTOMATIC path is suppressed — explicit activation (lockScreen /
// double-click a saver / previewSaver) still works, so a test can exercise the
// saver deliberately. Escape hatch for a test that wants the real idle timer
// under automation: `?saver=1` or localStorage["yore.saver.forceIdle"]="1"
// (the explicit opt-out in (1) still wins over both).
function idleFireSuppressed() {
  try {
    const params = new URLSearchParams(location.search);
    // getAll, not get: an explicit `saver=0` disables even if a `saver=1` also
    // appears earlier in the query string (the off switch always wins).
    if (params.getAll("saver").includes("0")) return true;
    if (localStorage.getItem("yore.saver.disabled") === "1") return true;
    if (navigator.webdriver !== true) return false;
    if (params.get("saver") === "1") return false;
    if (localStorage.getItem("yore.saver.forceIdle") === "1") return false;
    return true;
  } catch {
    return false;
  }
}

interface SaverState {
  timeoutSec: number | null;
  enabled: Record<string, boolean>; // filled at init from registry
  idleTimer: ReturnType<typeof setTimeout> | null;
}

let state: SaverState = {
  timeoutSec: DEFAULT_TIMEOUT_SEC,
  enabled: {},
  idleTimer: null,
};

// ── Pool selection ───────────────────────────────────────────────────

function defaultsEnabledMap() {
  const map: Record<string, boolean> = {};
  for (const id of eligibleSaverIds()) map[id] = true;
  return map;
}

function activeEligibleIds() {
  const all = eligibleSaverIds();
  return all.filter((id) => state.enabled[id] !== false); // unknown → enabled
}

function pickRandomSaver() {
  const pool = activeEligibleIds();
  if (pool.length === 0) return null;
  return pool[Math.floor(Math.random() * pool.length)];
}

// ── Config persistence ───────────────────────────────────────────────

function loadConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveConfig() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        timeoutSec: state.timeoutSec,
        enabled: state.enabled,
      }),
    );
  } catch {
    // quota / private mode — non-fatal
  }
}

// ── Idle timer ───────────────────────────────────────────────────────

function clearIdleTimer() {
  if (state.idleTimer) {
    clearTimeout(state.idleTimer);
    state.idleTimer = null;
  }
}

function armIdleTimer() {
  clearIdleTimer();
  if (isSaverActive()) return;
  if (idleFireSuppressed()) return; // headless/automation — see idleFireSuppressed
  if (state.timeoutSec == null) return; // "Never"
  if (activeEligibleIds().length === 0) return; // empty pool
  if (document.hidden) return; // visibility handler re-arms
  state.idleTimer = setTimeout(onIdleFired, state.timeoutSec * 1000);
}

function onIdleFired() {
  state.idleTimer = null;
  const id = pickRandomSaver();
  if (id) startSaver(id);
}

// Start a saver via the runner, re-arming the idle timer when it dismisses.
// Clearing the idle timer up front avoids a pending timer firing mid-run.
function startSaver(id: string, { isPreview = false } = {}) {
  clearIdleTimer();
  runSaver(id, { isPreview, onDismiss: armIdleTimer });
}

// ── Idle-reset input listeners ───────────────────────────────────────
// While no saver is running, any input means the user is active → reset the
// idle countdown. (While a saver IS running, the runner owns input — it
// dismisses on any of these, and armIdleTimer no-ops anyway.)

function installIdleListeners() {
  const opts = { capture: true, passive: true };
  const reset = () => {
    if (!isSaverActive()) armIdleTimer();
  };
  window.addEventListener("pointermove", reset, opts);
  window.addEventListener("pointerdown", reset, opts);
  window.addEventListener("wheel", reset, opts);
  window.addEventListener("touchstart", reset, opts);
  window.addEventListener("keydown", reset, opts);

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearIdleTimer();
    else armIdleTimer();
  });
}

// ── Public API ───────────────────────────────────────────────────────

export function initScreensaver() {
  state.enabled = defaultsEnabledMap();
  const stored = loadConfig();
  if (stored) {
    if (stored.timeoutSec !== undefined) state.timeoutSec = stored.timeoutSec;
    if (stored.enabled && typeof stored.enabled === "object") {
      // Only adopt entries whose ids are still in the registry; unknown ids
      // from older versions get dropped silently.
      const known = new Set(eligibleSaverIds());
      for (const [id, on] of Object.entries(stored.enabled)) {
        if (known.has(id)) state.enabled[id] = !!on;
      }
    }
  }
  installIdleListeners();
  armIdleTimer();
}

export function getConfig() {
  return {
    timeoutSec: state.timeoutSec,
    enabled: { ...state.enabled },
  };
}

export function setConfig(partial: {
  enabled?: Record<string, boolean>;
  timeoutSec?: number | null;
}) {
  if (partial.timeoutSec !== undefined) state.timeoutSec = partial.timeoutSec;
  if (partial.enabled) {
    for (const [id, on] of Object.entries(partial.enabled)) state.enabled[id] = on;
  }
  saveConfig();
  armIdleTimer();
}

export function previewSaver(id: string) {
  if (isSaverActive()) return;
  startSaver(id, { isPreview: true });
}

// Fire a specific saver as a proper takeover — same chrome as idle-fire and
// Lock Screen. Used when the user double-clicks a saver entry in the VFS.
export function activateSaver(id: string) {
  if (isSaverActive()) return;
  startSaver(id);
}

// "Lock Screen" — fire the screensaver right now. Same path as idle-fire, just
// user-triggered. Used by the Start menu and the taskbar context menu.
export function lockScreen() {
  if (isSaverActive()) return;
  const id = pickRandomSaver();
  if (id) startSaver(id);
}
