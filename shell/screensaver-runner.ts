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
import { property as busProperty } from "../sdk/system/bus.ts";
import { ScreensaverBackdrop } from "../sdk/gui/internal/widgets/screensaver-backdrop.ts";
import { pushKeyboardHandler } from "../sdk/platform/keyboard.ts";
import { onContextMenuShield, onScreensaverPointerActivity } from "../sdk/platform/input.ts";
import { captureFocus, restoreFocus, type FocusRestoreToken } from "../sdk/platform/focus.ts";
import { requestStartMenuClose, setSaverShellState } from "../sdk/platform/shell-state.ts";

async function closeAllMenus() {
  const m = await import("../sdk/gui/menu.ts");
  m.closeAllMenus(desktopEnvironment());
}

// Bus property mirroring the active flag. Subscribers fire with (next, prev) —
// initial call carries (false, undefined). meta-tracker.js mirrors this topic
// by STRING (to avoid importing this module's keyboard dependency), so the
// topic name is load-bearing — don't rename it.
export const TOPIC_SCREENSAVER_ACTIVE = "yore.screensaver.active";
export const screensaverActive = busProperty(TOPIC_SCREENSAVER_ACTIVE, false);

const POINTERMOVE_THRESHOLD = 5; // px cumulative before "real" input
// After a dismiss, keep the input shield up for this long so the keystroke or
// click that WOKE the saver can't also fire a shortcut — the trailing key of a
// combo (Cmd+W, Ctrl+Esc) or the contextmenu that trails a right-click.
const DISMISS_GUARD_MS = 500;

interface SaverRun {
  active: boolean;
  activeId: string | null;
  isPreview: boolean;
  movedSincePicked: number; // cumulative px for the pointermove threshold
  keyHandlerOff: (() => void) | null; // keyboard-broker shield unregister fn
  guardTimer: ReturnType<typeof setTimeout> | null; // delayed teardown of the input shield after dismiss
  dismissedAt: number; // performance.now() of the last dismiss
  priorFocus: FocusRestoreToken | null; // focus target to restore after dismiss
  onDismiss: (() => void) | null; // called once when the saver stops (for any reason)
  pointerListeners: (() => void) | null; // remove fn for the dismiss-on-pointer/wheel/touch set
}

let run: SaverRun = {
  active: false,
  activeId: null,
  isPreview: false,
  movedSincePicked: 0,
  keyHandlerOff: null,
  guardTimer: null,
  dismissedAt: 0,
  priorFocus: null,
  onDismiss: null,
  pointerListeners: null,
};

let backdrop: ScreensaverBackdrop | null = null;
let contextmenuGuarded = false;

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

function ensureBackdrop() {
  if (backdrop) return backdrop;
  backdrop = new ScreensaverBackdrop();
  desktopEnvironment().mount(backdrop);
  return backdrop;
}

// Suppress contextmenu while shielded so a right-click can't open a menu over
// the saver. Capture on window → runs before the desktop/app contextmenu
// handlers. Installed once, lazily, on the first run.
function ensureContextmenuGuard() {
  if (contextmenuGuarded) return;
  contextmenuGuarded = true;
  onContextMenuShield(isInputShielded);
}

// While the saver is up, ANY pointer/wheel/touch input dismisses it (keyboard
// is handled by the broker shield below). pointermove uses a cumulative-delta
// threshold so trackpad twitch doesn't dismiss instantly.
function installPointerDismiss() {
  if (run.pointerListeners) return;
  run.pointerListeners = onScreensaverPointerActivity({
    onMove: (movementX, movementY) => {
      run.movedSincePicked += Math.abs(movementX) + Math.abs(movementY);
      if (run.movedSincePicked >= POINTERMOVE_THRESHOLD) stopSaver();
    },
    onPress: () => stopSaver(),
  });
}

function removePointerDismiss() {
  if (run.pointerListeners) {
    run.pointerListeners();
    run.pointerListeners = null;
  }
}

// runSaver(id, { isPreview, onDismiss }) — take over the screen and run saver
// `id`. onDismiss fires exactly once when the saver stops (any input, an error,
// or stopSaver). No-op if a saver is already running or `id` is falsy.
export async function runSaver(
  id: string,
  {
    isPreview = false,
    onDismiss = null,
  }: { isPreview?: boolean; onDismiss?: (() => void) | null } = {},
) {
  if (run.active || !id) return;

  // A recent dismiss may have left the input shield installed for its guard
  // window; cancel that teardown so we reuse the same handler.
  if (run.guardTimer) {
    clearTimeout(run.guardTimer);
    run.guardTimer = null;
  }

  // Spec: saver replaces wallpaper. Stop any visual that's already running.
  const cur = currentVisualId();
  if (cur && cur !== id) stopApp(cur);

  // Close transient chrome that would otherwise float ABOVE the saver:
  // context menus stamp at a very high z-index, and an open Start menu would
  // reappear stale once the saver is dismissed.
  await closeAllMenus();
  requestStartMenuClose();

  run.priorFocus = captureFocus();
  run.active = true;
  run.activeId = id;
  run.isPreview = isPreview;
  run.movedSincePicked = 0;
  run.onDismiss = onDismiss;

  ensureContextmenuGuard();
  ensureBackdrop();
  enterSaverMode();
  setSaverShellState(true);
  screensaverActive.set(true);

  installPointerDismiss();
  // Keyboard shield: top of the broker stack so it sees every keydown first.
  // The first key dismisses; it KEEPS swallowing through the post-dismiss
  // guard window so a trailing combo key can't fire a shortcut. Reused if a
  // recent dismiss left it installed.
  if (!run.keyHandlerOff) {
    run.keyHandlerOff = pushKeyboardHandler("screensaver", () => {
      if (run.active) stopSaver();
      return true;
    });
  }

  try {
    await startApp(id);
  } catch (err) {
    console.error("[screensaver] failed to start", id, err);
    stopSaver();
  }
}

// stopSaver() — tear down the takeover and run the onDismiss callback. Safe to
// call when nothing is running (no-op).
export function stopSaver() {
  if (!run.active) return;
  const wasPreview = run.isPreview;
  const id = run.activeId;
  if (id) stopApp(id);
  setSaverShellState(false);
  exitSaverMode();
  removePointerDismiss();
  run.active = false;
  run.activeId = null;
  run.isPreview = false;
  run.movedSincePicked = 0;
  run.dismissedAt = performance.now();
  screensaverActive.set(false);

  // Keep the keyboard shield installed for a brief guard window so the
  // keystroke/click that woke the saver can't ALSO trigger a shortcut.
  if (run.guardTimer) clearTimeout(run.guardTimer);
  run.guardTimer = setTimeout(() => {
    run.guardTimer = null;
    if (run.active) return; // re-armed during the guard window
    if (run.keyHandlerOff) {
      run.keyHandlerOff();
      run.keyHandlerOff = null;
    }
  }, DISMISS_GUARD_MS);

  if (wasPreview) {
    // Reopen the saver config window. Lazy import to avoid a hard dependency
    // before that app exists.
    import("../sdk/system/apps.ts")
      .then((m) => m.openApp("settings-screensaver"))
      .catch(() => {
        /* config app may not be installed yet */
      });
  }

  const restoreTarget = run.priorFocus;
  run.priorFocus = null;
  restoreFocus(restoreTarget);

  const cb = run.onDismiss;
  run.onDismiss = null;
  if (cb) cb();
}
