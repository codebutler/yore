// Screen saver orchestrator — the POLICY layer. Tracks user idle, holds the
// enabled-pool + timeout config, and decides WHEN a saver runs. The actual
// full-screen takeover (backdrop, input capture, dismiss) lives in
// screensaver-runner.js; this just drives it via runSaver()/stopSaver().

import { eligibleSaverIds } from "./apps.ts";
import {
  runSaver,
  disposeScreensaverRunner,
  isSaverActive,
  isInputShielded,
  screensaverActive,
  TOPIC_SCREENSAVER_ACTIVE,
} from "../../shell/screensaver-runner.ts";
import { saverIdleSuppressed, saverOptedOut } from "./environment/internal/boot-flags.ts";
import { onIdleResetActivity } from "../platform/input.ts";
import { isPageHidden, onVisibilityChange } from "../platform/lifecycle.ts";
import { readLocalStorage, writeLocalStorage } from "../platform/storage.ts";
import { pushHandler } from "./keyboard.ts";

// Re-export the runtime's surface so existing importers of this module keep
// working (buzz subscribes to screensaverActive; others read the flags).
export { isSaverActive, isInputShielded, screensaverActive, TOPIC_SCREENSAVER_ACTIVE };

// ── Tunables ─────────────────────────────────────────────────────────
const DEFAULT_TIMEOUT_SEC = 120;
const STORAGE_KEY = "yore.saver";
// ─────────────────────────────────────────────────────────────────────

// Policy lives in sdk/system/environment/internal/boot-flags.ts (bun-tested leaf). Two layers:
//
//  1. `?saver=0` / yore.saver.disabled — HARD block. startSaver no-ops, so
//     idle-fire, Lock, Preview, and a double-clicked saver all refuse. This
//     is the agent switch; the old idle-only guard left lockScreen /
//     activateSaver / previewSaver able to paint a takeover on top of a
//     `?saver=0` session, which is why the param looked broken.
//  2. `navigator.webdriver` — idle-fire only. Playwright still needs
//     previewSaver() for the screensaver-settings scene. Pass `?saver=0`
//     anyway in headed/MCP Chrome, where webdriver may be absent.
//
// Escape hatch for the real idle timer under automation: `?saver=1` or
// localStorage["yore.saver.forceIdle"]="1" (`?saver=0` still wins).
// Flip localStorage["yore.saver.debug"]="1" to log every arm/start/block.

function dbg(...args: unknown[]) {
  if (readLocalStorage("yore.saver.debug") === "1") console.log("[saver]", ...args);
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
    const raw = readLocalStorage(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveConfig() {
  writeLocalStorage(
    STORAGE_KEY,
    JSON.stringify({
      timeoutSec: state.timeoutSec,
      enabled: state.enabled,
    }),
  );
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
  if (isSaverActive()) {
    dbg("armIdleTimer: skip, saver already active");
    return;
  }
  if (saverIdleSuppressed()) {
    dbg("armIdleTimer: skip, idle suppressed");
    return;
  }
  if (state.timeoutSec == null) {
    dbg("armIdleTimer: skip, timeout Never");
    return;
  }
  if (activeEligibleIds().length === 0) {
    dbg("armIdleTimer: skip, empty pool");
    return;
  }
  if (isPageHidden()) {
    dbg("armIdleTimer: skip, document hidden");
    return;
  }
  dbg("armIdleTimer: armed", state.timeoutSec, "s");
  state.idleTimer = setTimeout(onIdleFired, state.timeoutSec * 1000);
}

function onIdleFired() {
  state.idleTimer = null;
  const id = pickRandomSaver();
  dbg("onIdleFired: pick", id);
  if (id) startSaver(id);
}

// Start a saver via the runner, re-arming the idle timer when it dismisses.
// Clearing the idle timer up front avoids a pending timer firing mid-run.
// `?saver=0` hard-blocks every caller (idle, Lock, Preview, VFS open).
function startSaver(id: string, { isPreview = false } = {}): boolean {
  if (saverOptedOut()) {
    dbg("startSaver: blocked (opted out)", id, { isPreview });
    clearIdleTimer();
    return false;
  }
  dbg("startSaver: run", id, { isPreview });
  clearIdleTimer();
  void runSaver(id, {
    keyboard: pushHandler,
    isPreview,
    onDismiss: armIdleTimer,
  }).catch((error) => {
    console.error("[screensaver] takeover failed", error);
  });
  return true;
}

// ── Idle-reset input listeners ───────────────────────────────────────
// While no saver is running, any input means the user is active → reset the
// idle countdown. (While a saver IS running, the runner owns input — it
// dismisses on any of these, and armIdleTimer no-ops anyway.)

function installIdleListeners() {
  const reset = () => {
    if (!isSaverActive()) armIdleTimer();
  };
  const stopActivity = onIdleResetActivity(reset);
  const stopVisibility = onVisibilityChange((hidden) => {
    if (hidden) clearIdleTimer();
    else armIdleTimer();
  });
  return () => {
    try {
      stopActivity();
    } finally {
      stopVisibility();
      clearIdleTimer();
    }
  };
}

// ── Public API ───────────────────────────────────────────────────────

export function initScreensaver() {
  state.timeoutSec = DEFAULT_TIMEOUT_SEC;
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
  const stopIdle = installIdleListeners();
  dbg("initScreensaver", {
    timeoutSec: state.timeoutSec,
    idleSuppressed: saverIdleSuppressed(),
    optedOut: saverOptedOut(),
  });
  armIdleTimer();
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    try {
      stopIdle();
    } finally {
      disposeScreensaverRunner();
    }
  };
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

export function previewSaver(id: string): boolean {
  if (isSaverActive()) return false;
  return startSaver(id, { isPreview: true });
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
