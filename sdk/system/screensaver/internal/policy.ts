import { propertyAt } from "../../../std/record.ts";
// Screen saver orchestrator — the POLICY layer (the public face is
// ../../screensaver.ts). Tracks user idle, holds the
// enabled-pool + timeout config, and decides WHEN a saver runs. The actual
// full-screen takeover (backdrop, input capture, dismiss) lives in
// screensaver-runner.js; this just drives it via runSaver()/stopSaver().

import { APPS, eligibleSaverIds } from "../../apps.ts";
import { playFirst, shuffled, type SaverMayStart } from "./choose.ts";
import { saverIdleSuppressed, saverOptedOut } from "../../environment/internal/boot-flags.ts";
import { onIdleResetActivity } from "../../../platform/input.ts";
import { isPageHidden, onVisibilityChange } from "../../../platform/lifecycle.ts";
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";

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

/** The full-screen takeover the shell provides (shell/screensaver-runner.ts),
 *  handed in at boot so this policy never imports the shell. */
export interface SaverRunner {
  run(id: string, options: { isPreview: boolean; onDismiss: () => void }): void;
  isActive(): boolean;
  /** Tears the takeover down when the desktop session ends. */
  dispose?(): void;
}

let runner: SaverRunner | null = null;
const isSaverActive = () => runner?.isActive() ?? false;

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
  return all.filter((id) => propertyAt(state.enabled, id) !== false); // unknown → enabled
}

/** A saver made from a user's file is asked about before it first runs
 *  (scripting/internal/script-run.ts); the rest have nothing to ask. */
function mayStart(id: string): SaverMayStart {
  return propertyAt(APPS, id)?.mayStart;
}

/** Plays one of the pool that may run. When none may, one with nothing to
 *  ask does: the screen is still covered. */
function playFromPool(wanted: () => boolean): void {
  const pool = activeEligibleIds();
  if (pool.length === 0) return;
  const others = eligibleSaverIds().filter((id) => !pool.includes(id) && !mayStart(id));
  const ids = [...shuffled(pool), ...shuffled(others)];
  playFirst(ids, mayStart, wanted, (id) => startSaver(id));
}

// ── Config persistence ───────────────────────────────────────────────

function loadConfig() {
  try {
    const raw = readLocalStorage(STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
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

/** Counts every time the idle wait starts over or ends. */
let idleRound = 0;

function clearIdleTimer() {
  idleRound++;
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
  dbg("onIdleFired");
  const round = idleRound;
  playFromPool(() => round === idleRound && !isSaverActive() && !isPageHidden());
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
  if (!runner) return false;
  runner.run(id, { isPreview, onDismiss: armIdleTimer });
  return true;
}

/** Starts the saver the user named. Its question comes first, while there is
 *  no saver to cover it. */
function startNamed(id: string, options?: { isPreview: boolean }): boolean {
  if (!mayStart(id)) return startSaver(id, options);
  if (saverOptedOut() || !runner) return false;
  void allowSaver(id).then((yes) => {
    if (yes && !isSaverActive()) startSaver(id, options);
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

export function initScreensaver(takeover: SaverRunner) {
  runner = takeover;
  state.timeoutSec = DEFAULT_TIMEOUT_SEC;
  state.enabled = defaultsEnabledMap();
  const stored = loadConfig();
  if (stored) {
    if (
      "timeoutSec" in stored &&
      (stored.timeoutSec === null || typeof stored.timeoutSec === "number")
    )
      state.timeoutSec = stored.timeoutSec;
    if ("enabled" in stored && stored.enabled && typeof stored.enabled === "object") {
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
      if (runner === takeover) runner = null;
      takeover.dispose?.();
    }
  };
}

/** How the screen saver is set up. */
export interface SaverConfig {
  /** Seconds of idle before a saver plays, or null for never. */
  readonly timeoutSec: number | null;
  /** Which savers are in the pool, by id (one missing from here is in it). */
  readonly enabled: { readonly [id: string]: boolean };
}

export interface ScreensaverWorkerTransport {
  getConfig(): SaverConfig;
  setConfig(partial: {
    readonly enabled?: { readonly [id: string]: boolean };
    readonly timeoutSec?: number | null;
  }): void;
  previewSaver(id: string): boolean;
  activateSaver(id: string): void;
  lockScreen(): void;
  allowSaver(id: string, ask: boolean): Promise<boolean>;
}

let screensaverTransport: ScreensaverWorkerTransport | null = null;

/** Install the remote screensaver transport for an isolated app worker realm. */
export function setScreensaverWorkerTransport(next: ScreensaverWorkerTransport): () => void {
  screensaverTransport = next;
  return () => {
    if (screensaverTransport === next) screensaverTransport = null;
  };
}

/** How the screen saver is set up now. */
export function getConfig(): SaverConfig {
  if (screensaverTransport) return screensaverTransport.getConfig();
  return {
    timeoutSec: state.timeoutSec,
    enabled: { ...state.enabled },
  };
}

/** Sets how long the desktop waits idle before a saver plays, in seconds, or null for never (remembered). */
export function setIdleTimeout(seconds: number | null): void {
  setConfig({ timeoutSec: seconds });
}

/** Puts the saver `id` in the idle pool or takes it out (remembered). */
export function setSaverEnabled(id: string, on: boolean): void {
  setConfig({ enabled: { [id]: on } });
}

export function setConfig(partial: {
  readonly enabled?: { readonly [id: string]: boolean };
  readonly timeoutSec?: number | null;
}): void {
  if (screensaverTransport) {
    screensaverTransport.setConfig(partial);
    return;
  }
  if (partial.timeoutSec !== undefined) state.timeoutSec = partial.timeoutSec;
  if (partial.enabled) {
    for (const [id, on] of Object.entries(partial.enabled)) state.enabled[id] = on;
  }
  saveConfig();
  armIdleTimer();
}

/** Plays the saver `id` as a preview (any input ends it); false when one is already playing or savers are switched off here. */
export function previewSaver(id: string): boolean {
  if (screensaverTransport) return screensaverTransport.previewSaver(id);
  if (isSaverActive()) return false;
  return startNamed(id, { isPreview: true });
}

// Fire a specific saver as a proper takeover — same chrome as idle-fire and
// Lock Screen. Used when the user double-clicks a saver entry in the VFS.
/** Plays the saver `id` now, exactly as the idle timer would. */
export function activateSaver(id: string): void {
  if (screensaverTransport) {
    screensaverTransport.activateSaver(id);
    return;
  }
  if (isSaverActive()) return;
  startNamed(id);
}

// "Lock Screen" — fire the screensaver right now. Same path as idle-fire, just
// user-triggered. Used by the Start menu and the taskbar context menu.
/** Plays a saver from the pool now (the Start menu's Lock Screen). */
export function lockScreen(): void {
  if (screensaverTransport) {
    screensaverTransport.lockScreen();
    return;
  }
  if (isSaverActive()) return;
  playFromPool(() => !isSaverActive());
}

/**
 * Whether the saver `id` may run. One made from a file that may not have been
 * written on this computer is asked about, unless `ask` is false; any other
 * may. The idle wait and Lock Screen never ask: they play another one.
 */
export async function allowSaver(id: string, ask = true): Promise<boolean> {
  if (screensaverTransport) return screensaverTransport.allowSaver(id, ask);
  return (await mayStart(id)?.(ask)) ?? true;
}
