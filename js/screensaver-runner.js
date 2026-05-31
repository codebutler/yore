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

import { startApp, stopApp, currentVisualId } from "./app-registry.js";
import { enterSaverMode, exitSaverMode } from "./canvas-grid.js";
import { pushHandler } from "./keyboard.js";
import { property as busProperty } from "./bus.js";
import { closeAllMenus } from "./menu.js";
import { injectGlobalCss } from "./lib/pc-ui-dom/inject-global.js";

// Screen-saver takeover chrome. While `body.saver-active` is set:
//   - #grid (the canvas-grid background) is lifted above page content via
//     z-index so the saver's full-screen paint isn't covered by windows.
//   - #saver-backdrop fades to opaque (covers windows/dock underneath).
// The grid canvas continues painting — in saver mode it renders pure black
// + the active saver's layer; the saver-mode flag in canvas-grid.js handles
// that side. Any input dismisses the saver.
//
// Absorbed at module load from the deleted css/cb-screensaver.css. Both
// #saver-backdrop and the saver-active flag are owned by THIS module — the
// CSS only matters when the runner is loaded. Injects globally (no shadow
// adoption needed — both selectors target light-DOM elements).
injectGlobalCss(`
#saver-backdrop {
  position: fixed;
  inset: 0;
  background: #000;
  z-index: var(--z-saver);
  opacity: 0;
  transition: opacity 200ms ease;
  pointer-events: none;
}

body.saver-active #saver-backdrop {
  opacity: 1;
  pointer-events: auto;
}

body.saver-active #grid {
  z-index: calc(var(--z-saver) + 1);
}
`);

// Bus property mirroring the active flag. Subscribers fire with (next, prev) —
// initial call carries (false, undefined). meta-tracker.js mirrors this topic
// by STRING (to avoid importing this module's keyboard dependency), so the
// topic name is load-bearing — don't rename it.
export const TOPIC_SCREENSAVER_ACTIVE = "cb.screensaver.active";
export const screensaverActive = busProperty(TOPIC_SCREENSAVER_ACTIVE, false);

const POINTERMOVE_THRESHOLD = 5; // px cumulative before "real" input
// After a dismiss, keep the input shield up for this long so the keystroke or
// click that WOKE the saver can't also fire a shortcut — the trailing key of a
// combo (Cmd+W, Ctrl+Esc) or the contextmenu that trails a right-click.
const DISMISS_GUARD_MS = 500;

let run = {
  active: false,
  activeId: null,
  isPreview: false,
  movedSincePicked: 0, // cumulative px for the pointermove threshold
  keyHandlerOff: null, // keyboard-broker shield unregister fn
  guardTimer: null, // delayed teardown of the input shield after dismiss
  dismissedAt: 0, // performance.now() of the last dismiss
  priorFocus: null, // element to refocus after dismiss
  onDismiss: null, // called once when the saver stops (for any reason)
  pointerListeners: null, // {remove} for the dismiss-on-pointer/wheel/touch set
};

let backdrop = null;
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
  backdrop = document.createElement("div");
  backdrop.id = "saver-backdrop";
  document.body.appendChild(backdrop);
  return backdrop;
}

// Suppress contextmenu while shielded so a right-click can't open a menu over
// the saver. Capture on window → runs before the desktop/app contextmenu
// handlers. Installed once, lazily, on the first run.
function ensureContextmenuGuard() {
  if (contextmenuGuarded) return;
  contextmenuGuarded = true;
  window.addEventListener(
    "contextmenu",
    (e) => {
      if (isInputShielded()) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    true,
  );
}

// While the saver is up, ANY pointer/wheel/touch input dismisses it (keyboard
// is handled by the broker shield below). pointermove uses a cumulative-delta
// threshold so trackpad twitch doesn't dismiss instantly.
function installPointerDismiss() {
  if (run.pointerListeners) return;
  const opts = { capture: true, passive: true };
  const onMove = (e) => {
    run.movedSincePicked += Math.abs(e.movementX || 0) + Math.abs(e.movementY || 0);
    if (run.movedSincePicked >= POINTERMOVE_THRESHOLD) stopSaver();
  };
  const onPress = () => stopSaver();
  window.addEventListener("pointermove", onMove, opts);
  window.addEventListener("pointerdown", onPress, opts);
  window.addEventListener("wheel", onPress, opts);
  window.addEventListener("touchstart", onPress, opts);
  run.pointerListeners = () => {
    window.removeEventListener("pointermove", onMove, opts);
    window.removeEventListener("pointerdown", onPress, opts);
    window.removeEventListener("wheel", onPress, opts);
    window.removeEventListener("touchstart", onPress, opts);
  };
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
export async function runSaver(id, { isPreview = false, onDismiss = null } = {}) {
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
  closeAllMenus();
  document.dispatchEvent(new CustomEvent("cb-start:close"));

  run.priorFocus =
    document.activeElement && document.activeElement !== document.body
      ? document.activeElement
      : null;
  run.active = true;
  run.activeId = id;
  run.isPreview = isPreview;
  run.movedSincePicked = 0;
  run.onDismiss = onDismiss;

  ensureContextmenuGuard();
  ensureBackdrop();
  enterSaverMode();
  document.body.classList.add("saver-active");
  screensaverActive.set(true);

  installPointerDismiss();
  // Keyboard shield: top of the broker stack so it sees every keydown first.
  // The first key dismisses; it KEEPS swallowing through the post-dismiss
  // guard window so a trailing combo key can't fire a shortcut. Reused if a
  // recent dismiss left it installed.
  if (!run.keyHandlerOff) {
    run.keyHandlerOff = pushHandler("screensaver", () => {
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
  document.body.classList.remove("saver-active");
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
    import("./app-registry.js")
      .then((m) => m.openApp("settings-screensaver"))
      .catch(() => {
        /* config app may not be installed yet */
      });
  }

  const restoreTarget = run.priorFocus;
  run.priorFocus = null;
  if (restoreTarget && restoreTarget.isConnected && typeof restoreTarget.focus === "function") {
    try {
      restoreTarget.focus({ preventScroll: true });
    } catch {
      /* ignore */
    }
  }

  const cb = run.onDismiss;
  run.onDismiss = null;
  if (cb) cb();
}
