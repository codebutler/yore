import { desktopEnvironment } from "../sdk/system/environment/internal/ui-environment.ts";
// Screensaver runner — the full-screen takeover RUNTIME for a saver visual.
//
// This owns HOW a saver runs full-screen: it takes over the screen (a
// #saver-backdrop element + canvas-grid saver mode + body.saver-active),
// starts the saver visual, captures ALL input to dismiss it (key / pointer /
// wheel / touch), saves & restores focus, and keeps a brief post-dismiss
// "input shield" so the keystroke/click that woke the saver can't also fire a
// shortcut. The orchestrator owns WHEN to run (idle policy, config, pool) and
// drives this via runSaver()/stopSaver().
//
// A saver is a VISUAL LAYER (sibling of wallpapers/games via startApp), not a
// dialog — which is why this is its own runtime and NOT built on the dialog/
// modal host: a modal floats a widget above a dimmed background, whereas a
// saver's full-screen visual IS the content.

import { startApp, stopApp, currentVisualId } from "../sdk/system/apps.ts";
import { enterSaverMode, exitSaverMode } from "../sdk/system/wallpaper/internal/canvas-grid.ts";
import { screensaverActive } from "../sdk/system/environment/internal/screensaver-state.ts";
export {
  screensaverActive,
  TOPIC_SCREENSAVER_ACTIVE,
} from "../sdk/system/environment/internal/screensaver-state.ts";
import { ScreensaverBackdrop } from "../sdk/gui/toolkit.ts";
import type { KeyboardBroker } from "../sdk/platform/keyboard.ts";
import { onContextMenuShield, onScreensaverPointerActivity } from "../sdk/platform/input.ts";
import { captureFocus, restoreFocus, type FocusRestoreToken } from "../sdk/platform/focus.ts";
import { requestStartMenuClose, setSaverShellState } from "../sdk/platform/shell-state.ts";
import {
  ScreensaverKeyboardShield,
  type ScreensaverKeyboardShieldReceipt,
} from "./screensaver-keyboard-shield.ts";

async function closeAllMenus() {
  const m = await import("../sdk/gui/menu.ts");
  m.closeAllMenus(desktopEnvironment());
}

// Bus property mirroring the active flag. Subscribers fire with (next, prev) —
// initial call carries (false, undefined). meta-tracker.js mirrors this topic
// by STRING (to avoid importing this module's keyboard dependency), so the
// topic name is load-bearing — don't rename it.

const POINTERMOVE_THRESHOLD = 5; // px cumulative before "real" input
// After a dismiss, keep the input shield up for this long so the keystroke or
// click that WOKE the saver can't also fire a shortcut — the trailing key of a
// combo (Cmd+W, Ctrl+Esc) or the contextmenu that trails a right-click.
const DISMISS_GUARD_MS = 500;

interface SaverRun {
  active: boolean;
  activeOwner: object | null;
  setup: object | null;
  saverModeOwner: object | null;
  shellStateOwner: object | null;
  activePropertyOwner: object | null;
  activeId: string | null;
  isPreview: boolean;
  movedSincePicked: number; // cumulative px for the pointermove threshold
  keyboardShield: ScreensaverKeyboardShield;
  keyboardShieldReceipt: ScreensaverKeyboardShieldReceipt | null;
  keyboardShieldOwner: object | null;
  guardTimer: ReturnType<typeof setTimeout> | null; // delayed teardown of the input shield after dismiss
  dismissedAt: number; // performance.now() of the last dismiss
  priorFocus: FocusRestoreToken | null; // focus target to restore after dismiss
  onDismiss: (() => void) | null; // called once when the saver stops (for any reason)
  pointerListeners: (() => void) | null; // remove fn for the dismiss-on-pointer/wheel/touch set
}

let run: SaverRun = {
  active: false,
  activeOwner: null,
  setup: null,
  saverModeOwner: null,
  shellStateOwner: null,
  activePropertyOwner: null,
  activeId: null,
  isPreview: false,
  movedSincePicked: 0,
  keyboardShield: new ScreensaverKeyboardShield(),
  keyboardShieldReceipt: null,
  keyboardShieldOwner: null,
  guardTimer: null,
  dismissedAt: -Infinity,
  priorFocus: null,
  onDismiss: null,
  pointerListeners: null,
};

let disposing = false;
let lifetime = 0;
let backdrop: ScreensaverBackdrop | null = null;
let contextmenuGuard: (() => void) | null = null;
let backdropMount: { dispose(): void } | null = null;

export function isSaverActive() {
  return run.active;
}

// True while the saver is up OR within the brief post-dismiss guard window.
// The contextmenu suppressor consults this so a right-click that wakes the
// saver doesn't trail a menu over the fading backdrop.
export function isInputShielded() {
  if (run.active) return true;
  return performance.now() - run.dismissedAt < DISMISS_GUARD_MS;
}

function dismissSaverFromKeyboard(): boolean {
  if (!run.active && !run.guardTimer) return false;
  if (run.active) stopSaver();
  return true;
}

function ensureBackdrop() {
  if (backdrop) return backdrop;
  backdrop = new ScreensaverBackdrop();
  backdropMount = desktopEnvironment().mount(backdrop);
  return backdrop;
}

// Suppress contextmenu while shielded so a right-click can't open a menu over
// the saver. Capture on window → runs before the desktop/app contextmenu
// handlers. Installed once, lazily, on the first run.
function ensureContextmenuGuard() {
  if (contextmenuGuard) return;
  contextmenuGuard = onContextMenuShield(isInputShielded);
}

// While the saver is up, ANY pointer/wheel/touch input dismisses it (keyboard
// is handled by the broker shield below). pointermove uses a cumulative-delta
// threshold so trackpad twitch doesn't dismiss instantly.
function installPointerDismiss(): (() => void) | null {
  if (run.pointerListeners) return null;
  const dispose = onScreensaverPointerActivity({
    onMove: (movementX, movementY) => {
      run.movedSincePicked += Math.abs(movementX) + Math.abs(movementY);
      if (run.movedSincePicked >= POINTERMOVE_THRESHOLD) stopSaver();
    },
    onPress: () => stopSaver(),
  });
  run.pointerListeners = dispose;
  return dispose;
}

// runSaver(id, { keyboard, isPreview, onDismiss }) — take over the screen and run saver
// `id`. onDismiss fires exactly once when the saver stops (any input, an error,
// or stopSaver). No-op if a saver is already running or `id` is falsy.
export async function runSaver(
  id: string,
  {
    keyboard,
    isPreview = false,
    onDismiss = null,
  }: {
    keyboard: KeyboardBroker;
    isPreview?: boolean;
    onDismiss?: (() => void) | null;
  },
) {
  if (disposing || run.active || !id) return;
  const setup = {};
  run.setup = setup;
  let receipt: ScreensaverKeyboardShieldReceipt | null = null;
  let priorFocus: FocusRestoreToken | null = null;
  let pointerDispose: (() => void) | null = null;
  let committed = false;
  let superseded = false;
  let primary: unknown;
  let failed = false;
  const cleanupFailures: unknown[] = [];
  const assertPreparing = () => {
    if (run.setup !== setup || !receipt?.current() || run.keyboardShieldOwner !== setup) {
      superseded = true;
      throw setup;
    }
  };

  try {
    // A recent dismiss may have left the input shield installed for its guard
    // window; cancel that teardown so the exact receipt can be adopted below.
    if (run.guardTimer) {
      clearTimeout(run.guardTimer);
      run.guardTimer = null;
    }

    // Changing compositions retires the old receipt before registering the
    // replacement. The returned lifetime keeps all later rollback exact.
    receipt = run.keyboardShield.acquire(keyboard, dismissSaverFromKeyboard);
    if (run.setup !== setup || !receipt.current()) {
      superseded = true;
      throw setup;
    }
    run.keyboardShieldReceipt = receipt;
    run.keyboardShieldOwner = setup;

    // Spec: saver replaces wallpaper. Stop any visual that's already running.
    const cur = currentVisualId();
    assertPreparing();
    if (cur && cur !== id) {
      stopApp(cur);
      assertPreparing();
    }

    // Close transient chrome that would otherwise float ABOVE the saver:
    // context menus stamp at a very high z-index, and an open Start menu would
    // reappear stale once the saver is dismissed.
    await closeAllMenus();
    assertPreparing();
    requestStartMenuClose();
    assertPreparing();

    priorFocus = captureFocus();
    assertPreparing();
    ensureContextmenuGuard();
    assertPreparing();
    ensureBackdrop();
    assertPreparing();

    run.priorFocus = priorFocus;
    priorFocus = null;
    run.active = true;
    run.activeOwner = setup;
    run.activeId = id;
    run.isPreview = isPreview;
    run.movedSincePicked = 0;
    run.onDismiss = onDismiss;

    run.saverModeOwner = setup;
    enterSaverMode();
    if (run.activeOwner !== setup) throw setup;
    run.shellStateOwner = setup;
    setSaverShellState(true);
    if (run.activeOwner !== setup) throw setup;
    run.activePropertyOwner = setup;
    screensaverActive.set(true);
    if (run.activeOwner !== setup) throw setup;
    pointerDispose = installPointerDismiss();
    if (run.activeOwner !== setup) throw setup;

    run.setup = null;
    committed = true;
  } catch (error) {
    if (error === setup || superseded) superseded = true;
    else {
      failed = true;
      primary = error;
    }
  }

  if (!committed) {
    if (run.setup === setup) run.setup = null;
    let restoreTarget = priorFocus;
    let restoreRequiresActiveOwner = false;
    priorFocus = null;
    if (run.activeOwner === setup) {
      run.active = false;
      run.activeId = null;
      run.isPreview = false;
      run.movedSincePicked = 0;
      run.onDismiss = null;
      restoreTarget = run.priorFocus;
      restoreRequiresActiveOwner = true;
      run.priorFocus = null;
    }
    if (pointerDispose && run.pointerListeners === pointerDispose) {
      run.pointerListeners = null;
      try {
        pointerDispose();
      } catch (error) {
        cleanupFailures.push(error);
      }
    }
    if (run.activePropertyOwner === setup) {
      run.activePropertyOwner = null;
      try {
        screensaverActive.set(false);
      } catch (error) {
        cleanupFailures.push(error);
      }
    }
    if (run.shellStateOwner === setup) {
      run.shellStateOwner = null;
      try {
        setSaverShellState(false);
      } catch (error) {
        cleanupFailures.push(error);
      }
    }
    if (run.saverModeOwner === setup) {
      run.saverModeOwner = null;
      try {
        exitSaverMode();
      } catch (error) {
        cleanupFailures.push(error);
      }
    }
    if (restoreTarget && (!restoreRequiresActiveOwner || run.activeOwner === setup)) {
      try {
        restoreFocus(restoreTarget);
      } catch (error) {
        cleanupFailures.push(error);
      }
    }
    if (run.activeOwner === setup) run.activeOwner = null;
    if (receipt && run.keyboardShieldOwner === setup) {
      run.keyboardShieldOwner = null;
      if (run.keyboardShieldReceipt === receipt) run.keyboardShieldReceipt = null;
      try {
        receipt.release();
      } catch (error) {
        cleanupFailures.push(error);
      }
    }
    if (failed) {
      if (cleanupFailures.length)
        throw new AggregateError([primary, ...cleanupFailures], "Screensaver setup failed");
      throw primary;
    }
    if (cleanupFailures.length)
      throw new AggregateError(cleanupFailures, "Screensaver setup cleanup failed");
    if (superseded) return;
  }

  // Keyboard shield: top of the broker stack so it sees every keydown first.
  // The first key dismisses; it KEEPS swallowing through the post-dismiss
  // guard window so a trailing combo key can't fire a shortcut. Reused if a
  // recent dismiss left it installed.
  try {
    await startApp(id);
  } catch (err) {
    console.error("[screensaver] failed to start", id, err);
    if (run.activeOwner === setup) {
      try {
        stopSaver();
      } catch (cleanupError) {
        throw new AggregateError([err, cleanupError], "Screensaver start cleanup failed");
      }
      throw err;
    }
  }
}

// stopSaver() — tear down the takeover and run the onDismiss callback. Safe to
// call when nothing is running (no-op).
export function stopSaver() {
  if (!run.active) return;
  const owner = run.activeOwner;
  const wasPreview = run.isPreview;
  const id = run.activeId;
  const pointer = run.pointerListeners;
  const restoreTarget = run.priorFocus;
  const cb = run.onDismiss;
  // Retire admission before callbacks. Reentrant starts must own new state.
  run.activeOwner = null;
  if (run.setup === owner) run.setup = null;
  run.active = false;
  run.activeId = null;
  run.isPreview = false;
  run.movedSincePicked = 0;
  run.pointerListeners = null;
  run.priorFocus = null;
  run.onDismiss = null;
  run.dismissedAt = performance.now();

  // Install the exact wake guard before cleanup can reenter and start a saver.
  if (run.guardTimer) clearTimeout(run.guardTimer);
  const shieldReceipt = run.keyboardShieldReceipt;
  const guardOwner = {};
  run.keyboardShieldOwner = shieldReceipt?.current() ? guardOwner : null;
  let timer: ReturnType<typeof setTimeout>;
  timer = setTimeout(() => {
    if (run.guardTimer === timer) run.guardTimer = null;
    if (run.active) return;
    if (
      !shieldReceipt ||
      run.keyboardShieldReceipt !== shieldReceipt ||
      run.keyboardShieldOwner !== guardOwner
    )
      return;
    run.keyboardShieldReceipt = null;
    run.keyboardShieldOwner = null;
    shieldReceipt.release();
  }, DISMISS_GUARD_MS);
  run.guardTimer = timer;

  const failures: unknown[] = [];
  const attempt = (fn: () => void) => {
    try {
      fn();
    } catch (error) {
      failures.push(error);
    }
  };
  if (id) attempt(() => stopApp(id));
  if (run.shellStateOwner === owner) {
    run.shellStateOwner = null;
    attempt(() => setSaverShellState(false));
  }
  if (run.saverModeOwner === owner) {
    run.saverModeOwner = null;
    attempt(exitSaverMode);
  }
  attempt(() => pointer?.());
  if (run.activePropertyOwner === owner) {
    run.activePropertyOwner = null;
    attempt(() => screensaverActive.set(false));
  }
  if (!run.active) {
    attempt(() => restoreFocus(restoreTarget));
    if (wasPreview) {
      const previewLifetime = lifetime;
      import("../sdk/system/apps.ts")
        .then((m) => {
          if (lifetime === previewLifetime) return m.openApp("settings-screensaver");
        })
        .catch((error) => console.error("[screensaver] reopening settings failed", error));
    }
    if (cb) attempt(cb);
  }
  if (failures.length) throw new AggregateError(failures, "Screensaver dismissal failed");
}

/** The desktop owns the runner, including a dormant backdrop and wake guard. */
export function disposeScreensaverRunner(): void {
  if (disposing) return;
  disposing = true;
  lifetime++;
  run.setup = null;
  run.onDismiss = null;
  run.isPreview = false;
  const failures: unknown[] = [];
  try {
    stopSaver();
  } catch (error) {
    failures.push(error);
  }
  if (run.guardTimer) clearTimeout(run.guardTimer);
  run.guardTimer = null;
  run.dismissedAt = -Infinity;
  const shield = run.keyboardShieldReceipt;
  run.keyboardShieldReceipt = null;
  run.keyboardShieldOwner = null;
  const pointer = run.pointerListeners;
  run.pointerListeners = null;
  const context = contextmenuGuard;
  contextmenuGuard = null;
  const mount = backdropMount;
  backdropMount = null;
  backdrop = null;
  for (const cleanup of [
    () => shield?.release(),
    () => pointer?.(),
    () => context?.(),
    () => mount?.dispose(),
  ]) {
    try {
      cleanup();
    } catch (error) {
      failures.push(error);
    }
  }
  disposing = false;
  if (failures.length) throw new AggregateError(failures, "Screensaver disposal failed");
}
