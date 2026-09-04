// Window lifecycle: close / minimize / restore / maximize / show / hide.
// Owns the FLIP morph that targets the matching retained task-button Widget.
//
// Close vs. minimize are two distinct affordances:
//   • Close (×) DESTROYS the window — fade out, remove from the DOM, fire
//     cb.window.closed so the registry sweeps the owning record (unless a
//     tray icon / active visual keeps the app running). Resource-owning
//     apps release sockets/audio/shells via the cb.window.before-close
//     signal that fires first. Apps that want close-to-hide instead
//     (tray-resident Mail/Calendar/…) opt in via mountWindow's onClose.
//   • Minimize (_) / collapse HIDES the window — FLIP morph into the task
//     button, which stays so the user can restore it.
//
// Target element for the minimize FLIP is the task-button control in the taskbar
// (falling back to the tray icon for tray-only apps like Egg).
//
// Bus signals emitted from this module (subscribers receive the yore-window):
//   cb.window.before-minimize — minimize() about to run (Amp ignores;
//                               audio keeps playing while minimized).
//   cb.window.before-close    — close() about to run (Amp subscribes
//                               to pause audio + viz rAF; Notes/Paint/etc.
//                               flush unsaved state).
//   cb.window.closed          — fired after the close animation kicks off;
//                               app-registry uses it for the auto-quit
//                               check on the last-window-of-an-app case.

import {
  bringToFront,
  focusPrevious,
  notifyWindowDeactivated,
  removeFromActiveStack,
  snapRectFor,
  workingArea,
} from "./window-manager/index.ts";
import { saveClusterOpenState } from "./window-manager/cluster.ts";
import { confirmDialog } from "./dialog.ts";
import { isMobile } from "./mobile.ts";
import { emit as busEmit } from "./bus.ts";
import { captureWindow, hostsEnabled, setWindowHostSkipped } from "./html-canvas.ts";
import { animDuration } from "./anim-speed.ts";
import { fxEnabled } from "./window-effects/prefs.ts";
import {
  WINDOW_SEL,
  closestWindow,
  isWindowEl,
  type WindowEl,
} from "./window-manager/window-el.ts";
import { WindowHandle, windowHandle } from "../sdk/platform/window.ts";
import { clearWindowAnimationState, windowAnimationState } from "./window-manager/window-state.ts";
import { getWindowClosePrompt } from "./window-manager/window-policy-state.ts";
import {
  clearGenieSnapshot,
  genieSnapshot,
  setGenieSnapshot,
} from "./window-effects/genie-state.ts";
import { taskButtonControlId } from "./taskbar/window-identity.ts";
// Type-only: the frame widget's intent surface (`bindWindowFrameActions`
// below) and the menu-item shape. The runtime objects arrive as parameters /
// through the lazy menu import — no static runtime edge into sdk/gui.
import type { Window } from "../sdk/gui/toolkit.ts";
import type { MenuItem } from "../sdk/gui/menu.ts";

const FADE_MS = 150;
const SHRINK_MS = 300;
export const SHOW_HIDE_MS = 500; // matches .fade-in transition in base.css

// Bus topics. Subscribers receive the yore-window element as the payload.
export const TOPIC_BEFORE_MINIMIZE = "yore.window.before-minimize";
export const TOPIC_BEFORE_CLOSE = "yore.window.before-close";
export const TOPIC_WINDOW_CLOSED = "yore.window.closed";

// ── Helpers ──────────────────────────────────────────────────────────

function clusterMembers(win: WindowEl): WindowEl[] {
  const group = win.getAttribute("group");
  return group
    ? [...document.querySelectorAll<WindowEl>(`${WINDOW_SEL}[group="${group}"]`)]
    : [win];
}

function resolveWindow(value: unknown): WindowEl | null {
  if (value instanceof WindowHandle) return value.node() as WindowEl;
  return isWindowEl(value) ? value : closestWindow(value);
}

function animationState(win: WindowEl) {
  return windowAnimationState(windowHandle(win));
}

// FLIP morph target for this window. Prefers the task button; falls
// back to the tray icon for tray-only apps (Egg).
function taskButtonFor(win: WindowEl) {
  const btn = document.getElementById(taskButtonControlId(win));
  if (btn) return btn;
  if (win.dataset.trayId) {
    return document.querySelector(`#yore-tray > #${CSS.escape(win.dataset.trayId)}`);
  }
  return null;
}

// ── FLIP morph ───────────────────────────────────────────────────────
// The whole window (contents included) shrinks as ONE composited layer —
// no fade, no layout reflow (transform never triggers layout) — landing on
// the task button's FULL footprint (non-uniform scale on both axes) so the
// post-morph hide is imperceptible. Restore plays the same morph in reverse.

type RectLike = { left: number; top: number; width: number; height: number };

function flipTransform(winRect: RectLike, targetRect: RectLike) {
  const dx = targetRect.left + targetRect.width / 2 - (winRect.left + winRect.width / 2);
  const dy = targetRect.top + targetRect.height / 2 - (winRect.top + winRect.height / 2);
  const scaleX = winRect.width ? targetRect.width / winRect.width : 0.1;
  const scaleY = winRect.height ? targetRect.height / winRect.height : 0.1;
  return `translate(${dx}px, ${dy}px) scale(${scaleX}, ${scaleY})`;
}

function animateToTarget(
  win: WindowEl,
  targetRect: RectLike,
  opts: { onComplete?: () => void } = {},
) {
  // FLIP the frame box (host when hosted) — transforming the child inside a
  // static host wouldn't move the painted host bitmap.
  const box = windowHandle(win).frameNode();
  const transform = flipTransform(box.getBoundingClientRect(), targetRect);
  const ms = animDuration(SHRINK_MS);

  win.dataset.animating = "1";
  box.style.transformOrigin = "center";
  box.style.transition = `transform ${ms}ms ease`;
  void box.offsetHeight;
  box.style.transform = transform;

  setTimeout(() => {
    win.classList.add("minimized");
    box.style.transform = "";
    box.style.transition = "";
    box.style.transformOrigin = "";
    delete win.dataset.animating;
    win.classList.remove("active");
    removeFromActiveStack(win);
    notifyWindowDeactivated(win);
    if (opts.onComplete) opts.onComplete();
  }, ms);
}

function animateFromTarget(
  win: WindowEl,
  targetRect: RectLike,
  opts: { onComplete?: () => void } = {},
) {
  const ms = animDuration(SHRINK_MS);
  const box = windowHandle(win).frameNode();
  box.style.transformOrigin = "center";
  box.style.transition = "none";
  box.style.transform = flipTransform(box.getBoundingClientRect(), targetRect);
  void box.offsetHeight;

  box.style.transition = `transform ${ms}ms ease`;
  box.style.transform = "";

  setTimeout(() => {
    box.style.transition = "";
    box.style.transform = "";
    box.style.transformOrigin = "";
    delete win.dataset.animating;
    if (opts.onComplete) opts.onComplete();
  }, ms);
}

// ── Genie warp (html-in-canvas) ──────────────────────────────────────
// When drawElementImage is available we replace the affine FLIP with a true
// genie: snapshot the window to a texture, hide the live window, and pour the
// texture into the task button on a deforming WebGL mesh. Cluster non-leads
// just hide/show without their own warp (one snapshot per minimize is plenty;
// overlapping warps would only muddy the effect). Returns false if the
// snapshot couldn't be taken, so callers fall back to the FLIP.

async function genieMinimize(
  win: WindowEl,
  targetRect: DOMRect,
  members: WindowEl[],
  onComplete: () => void,
) {
  const { runGenie } = await import("./window-effects/genie.ts");
  // Host screen box — matches the captured host bitmap (not the child's
  // DPR² getBoundingClientRect).
  const rect = windowHandle(win).screenRect();
  const snapshot = await import("./html-canvas.ts").then((m) => m.captureWindow(win, { rect }));
  if (!snapshot) return false;
  setGenieSnapshot(windowHandle(win), snapshot);
  const warped = await runGenie(win, targetRect, "minimize", {
    snapshot,
    rect,
    onPrimed: () => {
      for (const m of members) {
        m.style.visibility = "hidden";
        setWindowHostSkipped(m, true);
      }
    },
  });
  // No warp (no WebGL): nothing has been touched yet, so hand the whole
  // minimize to the FLIP rather than dropping the window into place.
  if (!warped) return false;
  for (const m of members) {
    m.classList.add("minimized");
    m.style.visibility = "";
    setWindowHostSkipped(m, false);
    m.classList.remove("active");
    removeFromActiveStack(m);
    notifyWindowDeactivated(m);
  }
  if (onComplete) onComplete();
  return true;
}

async function genieRestore(
  win: WindowEl,
  targetRect: DOMRect,
  members: WindowEl[],
  onComplete: () => void,
) {
  // Reuse the snapshot captured at minimize — pouring the same pixels back
  // out avoids a flash while the live host is still display:none / skipped.
  const snapshot = genieSnapshot(windowHandle(win));
  if (!snapshot) return false; // FLIP-minimized or reloaded → caller falls back
  const { runGenie } = await import("./window-effects/genie.ts");
  // Un-minimize but keep the live window + host out of the composite until
  // the genie finishes. Skipping host paint is load-bearing: a paint while
  // win.visibility is hidden resets the host canvas to blank ("poof").
  for (const m of members) {
    m.classList.remove("minimized");
    m.style.visibility = "hidden";
    setWindowHostSkipped(m, true);
  }
  // Prefer the live host screen box once layout is back; fall back to the
  // rect stashed on the snapshot (also a host box as of the minimize path).
  const rect = () => {
    const live = windowHandle(win).screenRect();
    if (live.width > 0 && live.height > 0) return live;
    return snapshot.rect;
  };
  const warped = await runGenie(win, targetRect, "restore", {
    snapshot,
    rect,
    // Reveal the live window while the overlay still shows the final (full)
    // frame, then the overlay tears down — no gap.
    onFinish: () => {
      for (const m of members) {
        m.style.visibility = "";
        setWindowHostSkipped(m, false);
      }
    },
  });
  // No warp: `onFinish` never ran, so the members are still hidden and
  // skipped from the composite — undo that before the caller FLIPs, or the
  // window comes back invisible.
  if (!warped) {
    for (const m of members) {
      m.style.visibility = "";
      setWindowHostSkipped(m, false);
    }
    return false;
  }
  clearGenieSnapshot(windowHandle(win));
  if (onComplete) onComplete();
  return true;
}

// ── Burn on close (html-in-canvas) ───────────────────────────────────
// Every window of the cluster goes up in flames on its own overlay while the
// ordinary close proceeds underneath, untouched: the fade still runs, the
// removal still happens at SHOW_HIDE_MS, TOPIC_WINDOW_CLOSED still fires on
// the same schedule. The overlay owns a SNAPSHOT, so it happily outlives the
// window it came from — nothing in the close path waits on the fire.
//
// The capture is synchronous on purpose. `captureWindow(…, { fresh: false })`
// copies the already-warm host bitmap without awaiting a frame, so it lands
// before destroyWindowGroup's `.visible` removal can reach a paint. Deferring
// it behind the effect module's dynamic import would snapshot a faded window.
function igniteClose(members: WindowEl[]) {
  if (!hostsEnabled() || !fxEnabled("burn") || isMobile()) return;
  const pending: Array<
    Promise<{ win: WindowEl; canvas: HTMLCanvasElement; rect: RectLike } | null>
  > = [];
  for (const m of members) {
    if (m.classList.contains("minimized") || m.style.visibility === "hidden") continue;
    const rect = windowHandle(m).screenRect();
    if (!(rect.width > 0) || !(rect.height > 0)) continue;
    pending.push(
      captureWindow(m, { rect, fresh: false }).then((snap) =>
        snap ? { win: m, canvas: snap.canvas, rect } : null,
      ),
    );
  }
  if (!pending.length) return;
  void (async () => {
    const [{ runBurn }, { cancelWobble }, shots] = await Promise.all([
      import("./window-effects/burn.ts"),
      import("./window-effects/wobbly.ts"),
      Promise.all(pending),
    ]);
    for (const shot of shots) {
      if (!shot) continue;
      // A window closed mid-wobble is drawing on the wobbly overlay; stop it
      // here (not earlier — this is the one place the ordering against the
      // skip below is guaranteed) and leave the composite to us.
      cancelWobble(shot.win, false);
      // Hand the pixels over in ONE task: drop the live window from the
      // composite and draw the fire's first frame (runBurn primes
      // synchronously). Hiding earlier — before the module import resolves —
      // would blink the window out on the session's first close; hiding later
      // would show the half-faded live window through the holes the fire has
      // already eaten.
      setWindowHostSkipped(shot.win, true);
      void runBurn(shot.canvas, shot.rect);
    }
  })().catch(() => {
    /* decoration — a failed import must not affect the close */
  });
}

// ── Show / hide (no animation, just fade via .visible class) ─────────

// Show a window cluster. `bringToFront` defaults to true (matches every
// existing caller — most "show" gestures want focus). Pass `false` for
// background-notification flows (e.g. an incoming IM auto-opens its
// window without stealing focus from whatever the user is doing; the
// taskbar button pulses via requestAttention instead).
export function showWindowGroup(leadEl: unknown, { bringToFront: doBringToFront = true } = {}) {
  const lead = resolveWindow(leadEl);
  if (!lead) return;
  const members = clusterMembers(lead);
  for (const m of members) {
    // Subordinate panels the user explicitly closed (via their own X)
    // stay hidden when the cluster is re-shown — toggling them back is
    // a deliberate action via the lead window's panel-toggle controls.
    if (m.dataset.userClosed) continue;
    const state = animationState(m);
    if (state.hideTimer) {
      clearTimeout(state.hideTimer);
      state.hideTimer = null;
    }
    delete m.dataset.closed;
    m.classList.remove("visible");
    m.classList.remove("minimized");
  }
  // Force reflow so the upcoming .visible add re-triggers the transition.
  members.forEach((m) => {
    if (!m.dataset.userClosed) void m.offsetWidth;
  });
  for (const m of members) {
    if (!m.dataset.userClosed) m.classList.add("visible");
  }
  if (doBringToFront) bringToFront(lead);
  // Reflow once members are visible and measurable: a boot-time reflow runs
  // while the cluster is still minimized (zero-size), so shared-edge border
  // coverage was computed against stale sizes. Recompute now.
  const groupName = lead?.getAttribute("group");
  if (groupName) {
    import("./window-manager/cluster.ts").then(
      (m) => m.reflowCluster && m.reflowCluster(groupName),
    );
  }
}

// Mark a window as requesting attention. The retained taskbar button pulses
// until the window is activated, at which point the attribute is cleared
// by bringToFront in window-manager. Use for events that should surface
// non-intrusively (e.g. Buzz: incoming IM while the window isn't focused).
export function requestAttention(winOrChild: unknown) {
  const win = winOrChild ? resolveWindow(winOrChild) : null;
  if (!win) return;
  // If the window is already active and visible, the user is looking at
  // it — no point pulsing the taskbar button.
  if (win.classList.contains("active") && !win.classList.contains("minimized")) return;
  win.setAttribute("attention", "");
}

// Mark a window as having unsaved changes. The close paths
// (hideWindowGroup / closeWindow) confirm with the user before
// proceeding when any cluster member carries data-dirty. The close
// button picks up a red tint via CSS.
export function setWindowDirty(winOrChild: unknown, isDirty = true) {
  const win = winOrChild ? resolveWindow(winOrChild) : null;
  if (!win) return;
  if (isDirty) win.setAttribute("data-dirty", "1");
  else win.removeAttribute("data-dirty");
}

function clusterHasDirty(win: WindowEl) {
  return clusterMembers(win).some((m) => m.hasAttribute("data-dirty"));
}

function confirmDiscardChanges(win: WindowEl) {
  const label = win.getAttribute("label") || win.getAttribute("name") || "this window";
  return confirmDialog(`"${label}" has unsaved changes. Close anyway?`, {
    title: "Unsaved changes",
    okLabel: "Close",
    cancelLabel: "Cancel",
  });
}

// Close a window cluster: fade out, set data-closed (task button goes
// away), add .minimized once the fade completes. This is a VISUAL
// operation only — no app-teardown hooks fire here. App-level quit
// (audio stop, tray removal, etc.) happens via the registry's
// maybeQuit() check after the window is gone, or via explicit quit().
//
// Synchronous public signature — when a dirty cluster needs a confirm,
// we defer the actual hide until the dialog resolves. Callers don't
// need to await; nothing in this function returns a meaningful value.
//
// `opts.skipDirtyCheck = true` bypasses the unsaved-changes prompt
// (used by closeWindow which runs the check itself first so the
// TOPIC_BEFORE_CLOSE listeners don't fire on a cancelled close).
export function hideWindowGroup(winEl: unknown, opts: { skipDirtyCheck?: boolean } = {}) {
  const win = resolveWindow(winEl);
  if (!win || win.dataset.animating) return;
  if (!opts.skipDirtyCheck && clusterHasDirty(win)) {
    confirmDiscardChanges(win).then((ok) => {
      if (ok) hideWindowGroup(win, { skipDirtyCheck: true });
    });
    return;
  }
  const members = clusterMembers(win);
  for (const m of members) {
    m.dataset.closed = "1";
    const state = animationState(m);
    if (state.hideTimer) {
      clearTimeout(state.hideTimer);
      state.hideTimer = null;
    }
    m.classList.remove("visible");
    m.classList.remove("active");
    removeFromActiveStack(m);
    notifyWindowDeactivated(m);
    // Add .minimized (display:none) only AFTER the fade-out completes,
    // so the window doesn't snap away mid-transition.
    state.hideTimer = setTimeout(() => {
      m.classList.add("minimized");
      state.hideTimer = null;
    }, SHOW_HIDE_MS);
  }
  // Defer focus promotion until the fade-out finishes. Activating the
  // next window mid-fade flashes its .active chrome on top of the still-
  // visible closing window — reads as the focus jumping early.
  setTimeout(focusPrevious, SHOW_HIDE_MS);
  // Defer the auto-quit emit until the fade finishes. Otherwise the
  // registry's listener (which does w.remove() if the app's footprint
  // is empty) yanks the yore-window mid-fade — user sees the window
  // pop instead of fade out.
  setTimeout(() => notifyWindowClosed(win), SHOW_HIDE_MS);
}

// Destroy a window cluster: fade out, then REMOVE the windows from the
// DOM and signal closed so the registry can sweep the owning record (or
// keep it alive if a tray icon / active visual remains). This is the
// default for the × button — distinct from hideWindowGroup, which leaves
// the window in the DOM (display:none) for minimize / tray-app persist.
//
// Per-window resource teardown (collab sessions, audio, sockets, shell
// processes) is NOT done here — closeWindow fires TOPIC_BEFORE_CLOSE
// before delegating, and resource-owning apps subscribe to that to release
// what they own. This function only handles the window itself.
//
// The fade (drop .visible) runs first; the actual .remove() and the
// closed signal are deferred by SHOW_HIDE_MS so the window finishes
// animating out before it's yanked from the DOM.
export function destroyWindowGroup(winEl: unknown) {
  const win = resolveWindow(winEl);
  if (!win || win.dataset.animating) return;
  // If this is a modal or sheet window, tear down its host chrome (the
  // <dialog> + ::backdrop, or the sheet dim over the parent). Without this,
  // closing by any generic path (× button, closeWindow, killApp) removes the
  // yore-window but leaves the backdrop/dim behind. dialog.js's own buttons call
  // these teardowns directly; this covers every other close path.
  windowHandle(win).takeModalTeardown()?.();
  windowHandle(win).takeSheetTeardown()?.();
  const members = clusterMembers(win);
  // Compiz burn, on top of (never instead of) the normal fade-and-remove —
  // see igniteClose. Must run BEFORE .visible comes off: the snapshot is the
  // host's warm bitmap and a faded window paints faded into it.
  igniteClose(members);
  for (const m of members) {
    m.dataset.closed = "1";
    const state = animationState(m);
    if (state.hideTimer) {
      clearTimeout(state.hideTimer);
      state.hideTimer = null;
    }
    m.classList.remove("visible");
    m.classList.remove("active");
    removeFromActiveStack(m);
    notifyWindowDeactivated(m);
  }
  setTimeout(() => {
    for (const m of members) {
      const handle = windowHandle(m);
      clearWindowAnimationState(handle);
      clearGenieSnapshot(handle);
      m.remove();
    }
    // Fire after the windows are detached so the registry's handler sees
    // isConnected=false and unregisters them before the auto-quit sweep.
    notifyWindowClosed(win);
  }, SHOW_HIDE_MS);
  // Promote focus to the next window once the fade finishes — activating
  // it mid-fade flashes the next window's .active chrome over the closing
  // one (matches hideWindowGroup).
  setTimeout(focusPrevious, SHOW_HIDE_MS);
}

// "After-window-closed" hook — broadcast over the bus so the registry
// can install an auto-quit check without window-actions reaching back
// into app land. Called for the lead of the just-closed cluster.
function notifyWindowClosed(win: WindowEl) {
  busEmit(TOPIC_WINDOW_CLOSED, win);
}

// ── Public lifecycle ─────────────────────────────────────────────────

// Close the window the X button is part of. Confirms first if the
// cluster has unsaved changes (so TOPIC_BEFORE_CLOSE listeners don't fire on
// a cancelled close), fires the topic, then destroys the window (or runs
// the app's close-policy override). The dialog is async, so a dirty
// cluster defers the rest of the close until the user responds.
//
// Returns Promise<boolean>: true if the close proceeded, false if the
// user cancelled a prompt (or the window was mid-animation). The X
// button ignores the result; quitApp() awaits it to abort on cancel.
export function closeWindow(winOrChild: unknown) {
  const win = resolveWindow(winOrChild);
  if (!win || win.dataset.animating) return Promise.resolve(false);
  // Closing a non-lead group member dismisses just THAT panel (e.g.
  // hiding Amp's Timeline without tearing down the whole cluster).
  // The data-user-closed flag survives subsequent cluster minimize /
  // restore cycles so the panel stays hidden until explicitly reopened.
  const isSubordinate = win.hasAttribute("group") && !win.hasAttribute("group-lead");
  const finish = () => {
    busEmit(TOPIC_BEFORE_CLOSE, win);
    // Apps override the default DESTROY by setting a close action at mount
    // time (mountWindow's onClose option): Amp quits the whole app;
    // tray-resident apps (Mail, Calendar, Egg, …) hide so they keep
    // running in the background; document apps delete their draft first.
    const closeAction = windowHandle(win).closeAction();
    if (typeof closeAction === "function") {
      closeAction(windowHandle(win));
      return;
    }
    // Closing a subordinate cluster panel just hides that one panel (the
    // lead stays up). Closing a lead / standalone window destroys it.
    if (isSubordinate) hideSingleWindow(win);
    else destroyWindowGroup(win);
  };
  // The close prompt is authoritative when set — it represents the app's
  // own confirm-on-close (e.g. document windows asking "delete this
  // draft?"). Skip the generic dirty-cluster discard-changes prompt so
  // the user doesn't get asked twice for the same gesture.
  const closePrompt = getWindowClosePrompt(windowHandle(win));
  if (closePrompt) {
    return closePrompt().then((ok) => {
      if (ok) finish();
      return !!ok;
    });
  }
  if (clusterHasDirty(win)) {
    return confirmDiscardChanges(win).then((ok) => {
      if (ok) finish();
      return !!ok;
    });
  }
  finish();
  return Promise.resolve(true);
}

// Hide a single window without touching the rest of its cluster. Sets
// `data-user-closed` so re-show paths (showWindowGroup, restoreWindow)
// know to skip it.
export function hideSingleWindow(winEl: unknown) {
  const win = resolveWindow(winEl);
  if (!win) return;
  const state = animationState(win);
  win.dataset.userClosed = "1";
  win.dataset.closed = "1";
  if (state.hideTimer) {
    clearTimeout(state.hideTimer);
    state.hideTimer = null;
  }
  win.classList.remove("visible");
  win.classList.remove("active");
  removeFromActiveStack(win);
  notifyWindowDeactivated(win);
  state.hideTimer = setTimeout(() => {
    win.classList.add("minimized");
    state.hideTimer = null;
  }, FADE_MS);
  if (win.getAttribute("group")) saveClusterOpenState(win.getAttribute("group"));
}

// Reverse of hideSingleWindow: bring a single member back to visible
// without disturbing the rest of the cluster.
export function showSingleWindow(winEl: unknown) {
  const win = resolveWindow(winEl);
  if (!win) return;
  const state = animationState(win);
  if (state.hideTimer) {
    clearTimeout(state.hideTimer);
    state.hideTimer = null;
  }
  delete win.dataset.userClosed;
  delete win.dataset.closed;
  win.classList.remove("visible");
  win.classList.remove("minimized");
  void win.offsetWidth;
  win.classList.add("visible");
  bringToFront(win);
  // If we belong to a docked cluster, re-snap to our dock position so
  // a fresh reveal lands flush against our parent instead of at a
  // stale layout location (or wherever the window happened to be
  // before its first layout pass).
  const groupName = win.getAttribute("group");
  if (groupName && win.dataset.dockTo) {
    import("./window-manager/cluster.ts").then(
      (m) => m.reflowCluster && m.reflowCluster(groupName),
    );
  }
  if (groupName) saveClusterOpenState(groupName);
}

// Minimize: emits TOPIC_BEFORE_MINIMIZE, FLIP morphs the cluster into the
// task button. Task button stays visible (in `.min` state) so the user
// can click to restore.
export function minimizeWindow(winOrChild: unknown) {
  const win = resolveWindow(winOrChild);
  if (!win || win.dataset.animating) return;

  const button = taskButtonFor(win);
  if (!button) {
    // Mobile: there's no per-window task button (the bar shows a single
    // switcher), so we have nothing to FLIP-morph to. Just add
    // .minimized — the window hides and the switcher drawer keeps
    // listing it for restore. Don't fall through to hideWindowGroup;
    // that clears .visible/dataset.closed, and restoreWindow doesn't
    // re-add .visible, leaving the window opacity 0 after restore.
    if (isMobile()) {
      busEmit(TOPIC_BEFORE_MINIMIZE, win);
      const groupName = win.hasAttribute("group-lead") ? win.getAttribute("group") : null;
      const members = groupName
        ? [...document.querySelectorAll<WindowEl>(`${WINDOW_SEL}[group="${groupName}"]`)]
        : [win];
      for (const m of members) {
        if (m.dataset.userClosed) continue;
        m.classList.add("minimized");
        m.classList.remove("active");
        removeFromActiveStack(m);
        notifyWindowDeactivated(m);
      }
      focusPrevious();
      return;
    }
    // Desktop fallback for cluster non-leads: plain hide.
    busEmit(TOPIC_BEFORE_MINIMIZE, win);
    hideWindowGroup(win);
    return;
  }

  busEmit(TOPIC_BEFORE_MINIMIZE, win);

  // Briefly measure the target rect; while morphing, hide the button's
  // contents so it doesn't double-show during flight.
  const targetRect = button.getBoundingClientRect();
  button.setAttribute("morphing", "");

  const group = win.hasAttribute("group-lead") ? win.getAttribute("group") : null;
  const cluster = group
    ? [...document.querySelectorAll<WindowEl>(`${WINDOW_SEL}[group="${group}"]`)]
    : [win];

  // Skip subordinate panels the user already individually closed —
  // they're already display:none, so animating them is wasted work.
  const animMembers = cluster.filter((m) => !m.dataset.userClosed);
  if (!animMembers.length) {
    button.removeAttribute("morphing");
    focusPrevious();
    return;
  }

  const finishMinimize = () => {
    button.removeAttribute("morphing");
    focusPrevious();
  };

  // Genie when permanent hosts are up + the effect is enabled; FLIP otherwise.
  if (hostsEnabled() && fxEnabled("genie")) {
    win.dataset.animating = "1";
    genieMinimize(win, targetRect, animMembers, finishMinimize)
      // A GL failure mid-warp must still minimize the window: without the
      // catch the rejection escaped, `animating` stuck, and the window just
      // sat there (that is what a null WebGL context used to do).
      .catch((err) => {
        console.warn("[genie] minimize failed, falling back to FLIP:", err);
        return false;
      })
      .then((ok) => {
        delete win.dataset.animating;
        if (!ok) flipMinimize(animMembers, targetRect, finishMinimize);
      });
    return;
  }
  flipMinimize(animMembers, targetRect, finishMinimize);
}

function flipMinimize(animMembers: WindowEl[], targetRect: DOMRect, onDone: () => void) {
  let pending = animMembers.length || 1;
  for (const member of animMembers) {
    animateToTarget(member, targetRect, {
      onComplete: () => {
        if (--pending === 0) onDone();
      },
    });
  }
}

// Restore: reverse FLIP from the task button back to the window's
// resting position.
export function restoreWindow(winOrId: unknown) {
  let win: WindowEl | null;
  if (typeof winOrId === "string") {
    win = document.querySelector<WindowEl>(`${WINDOW_SEL}[data-min-id="${winOrId}"]`);
  } else {
    win = resolveWindow(winOrId);
  }
  if (!win || win.dataset.animating) return;

  const button = taskButtonFor(win);

  const group = win.hasAttribute("group-lead") ? win.getAttribute("group") : null;
  const cluster = group
    ? [...document.querySelectorAll<WindowEl>(`${WINDOW_SEL}[group="${group}"]`)]
    : [win];

  for (const m of cluster) {
    if (m.dataset.userClosed) continue; // stay hidden across restore
    m.dataset.animating = "1";
    delete m.dataset.closed;
    // Skip host paint BEFORE removing .minimized — otherwise syncVisibility
    // reveals the host and a paint of the still-hidden window blanks it.
    if (hostsEnabled()) setWindowHostSkipped(m, true);
    m.classList.remove("minimized");
  }
  bringToFront(win);

  const clearHostSkip = (members: WindowEl[]) => {
    for (const m of members) {
      m.style.visibility = "";
      if (hostsEnabled()) setWindowHostSkipped(m, false);
    }
  };

  if (!button) {
    // No animation target; just unhide (and re-enable host paint).
    clearHostSkip(cluster.filter((m) => !m.dataset.userClosed));
    for (const m of cluster) delete m.dataset.animating;
    return;
  }

  const targetRect = button.getBoundingClientRect();
  button.setAttribute("morphing", "");

  const animMembers = cluster.filter((m) => !m.dataset.userClosed);
  if (!animMembers.length) {
    button.removeAttribute("morphing");
    return;
  }
  const finishRestore = () => {
    for (const m of animMembers) delete m.dataset.animating;
    button.removeAttribute("morphing");
  };

  // Genie only when we still hold the snapshot from this window's minimize.
  // The cluster loop above already removed .minimized (window now visible), so
  // hide it SYNCHRONOUSLY here — before genieRestore's async import resolves —
  // or it flashes at full size for a frame before the warp.
  if (hostsEnabled() && fxEnabled("genie") && genieSnapshot(windowHandle(win))) {
    for (const m of animMembers) m.style.visibility = "hidden";
    genieRestore(win, targetRect, animMembers, finishRestore)
      .catch((err) => {
        console.warn("[genie] restore failed, falling back to FLIP:", err);
        return false;
      })
      .then((ok) => {
        if (!ok) {
          // Genie bailed — clear the skip so FLIP's live window is composited.
          clearHostSkip(animMembers);
          flipRestore(animMembers, targetRect, finishRestore);
        }
      });
    return;
  }
  // FLIP path (no snapshot / hosts off): if we set skip above for a hosts-on
  // restore without a genie texture, drop it now or the window stays invisible.
  clearHostSkip(animMembers);
  flipRestore(animMembers, targetRect, finishRestore);
}

function flipRestore(animMembers: WindowEl[], targetRect: DOMRect, onDone: () => void) {
  let pending = animMembers.length || 1;
  for (const member of animMembers) {
    animateFromTarget(member, targetRect, {
      onComplete: () => {
        if (--pending === 0) onDone();
      },
    });
  }
}

// ── Maximize / restore-size ──────────────────────────────────────────

const MAXIMIZE_MS = 230;

// Smoothly morph a window between two geometries (maximize ↔ unmaximize) by
// scaling a captured snapshot on a transform, so the window's content doesn't
// reflow-jank mid-resize. `applyGeometry` performs the real style/class change
// (run while the live window is hidden, so it reflows to its final size
// off-screen). Falls back to an instant apply when hosts are off or the
// snapshot can't be taken. Fire-and-forget.
async function morphResize(win: WindowEl, applyGeometry: () => void) {
  const { captureWindow } = await import("./html-canvas.ts");
  const fromRect = windowHandle(win).screenRect();
  const snap = await captureWindow(win, { rect: fromRect });
  if (!snap) {
    applyGeometry();
    bringToFront(win);
    return;
  }
  win.dataset.animating = "1";
  win.style.visibility = "hidden";
  // Skip before geometry so the screen composite never shows the resized
  // (still-hidden) host under the overlay. toRect comes from authored
  // styles × DPR — paint can't refresh the hit-test matrix while skipped.
  setWindowHostSkipped(win, true);
  applyGeometry();
  const toRect = windowHandle(win).styleRect();

  const canvas = snap.canvas;
  canvas.style.cssText =
    `position:fixed;left:${fromRect.left}px;top:${fromRect.top}px;` +
    `width:${fromRect.width}px;height:${fromRect.height}px;` +
    `transform-origin:top left;pointer-events:none;z-index:90000;margin:0`;
  document.body.appendChild(canvas);

  const sx = toRect.width / (fromRect.width || 1);
  const sy = toRect.height / (fromRect.height || 1);
  const dx = toRect.left - fromRect.left;
  const dy = toRect.top - fromRect.top;
  const ms = animDuration(MAXIMIZE_MS);
  await new Promise((resolve) => {
    requestAnimationFrame(() => {
      canvas.style.transition = `transform ${ms}ms ease`;
      canvas.style.transform = `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`;
      setTimeout(resolve, ms);
    });
  });

  win.style.visibility = "";
  setWindowHostSkipped(win, false);
  delete win.dataset.animating;
  bringToFront(win);
  canvas.remove();
}

export function toggleMaximize(winOrChild: unknown) {
  const win = resolveWindow(winOrChild);
  if (!win || win.dataset.animating) return;
  if (win.hasAttribute("no-maximize")) return;
  if (win.classList.contains("maximized")) unmaximizeWindow(win);
  else maximizeWindow(win);
}

export function maximizeWindow(winEl: unknown) {
  const win = resolveWindow(winEl);
  if (!win) return;
  if (win.classList.contains("maximized")) return;
  // Preserve the pre-snap rect when maximizing a snapped window — its
  // The animation state already holds the original floating geometry, so don't
  // overwrite it with the snapped rect.
  if (!win.classList.contains("snapped")) {
    animationState(win).preMaxRect = { ...windowHandle(win).frameStyle() };
  }
  win.classList.remove("snapped");
  windowHandle(win).setSnapRegion(null);
  const wa = workingArea();
  const apply = () => {
    win.classList.add("maximized");
    windowHandle(win).setFrame({
      left: wa.left,
      top: wa.top,
      width: wa.width,
      height: wa.height,
    });
    // On mobile we hide chrome and rely on yore-body's flex: 1 1 auto to fill
    // the window. applyHeight forces explicit pixel heights on inner
    // scroll/grid elements based on chrome offsets — but the yore-toolbar /
    // yore-statusbar selectors don't match per-app toolbars (e.g.
    // .yore-filer-toolbar), so the math undershoots and the grid renders
    // half-size. Skip it; flex layout sizes correctly without help.
    if (!isMobile()) windowHandle(win).applyHeight(wa.height);
  };
  // Warm-bitmap morph when permanent hosts are up (desktop only); instant
  // otherwise.
  if (hostsEnabled() && !isMobile()) morphResize(win, apply);
  else {
    apply();
    bringToFront(win);
  }
}

export function unmaximizeWindow(winEl: unknown) {
  const win = resolveWindow(winEl);
  if (!win) return;
  if (!win.classList.contains("maximized")) return;
  const apply = () => {
    restoreWindowRect(win);
    win.classList.remove("maximized");
  };
  if (hostsEnabled() && !isMobile()) morphResize(win, apply);
  else apply();
}

// ── Snap / split-screen tiling ───────────────────────────────────────
// macOS-style window tiling: snap the window to a half or quarter of the
// working area. Like maximize, the pre-snap rect is stashed (in the same
// animation-state slot, since a window is either floating, maximized, OR
// snapped) so a later restore returns the window to its previous size.
// The region is recorded on the handle (setSnapRegion) so the window-manager can
// re-tile it when the working area changes (viewport resize / struts).

export function snapWindow(win: unknown, region: string) {
  const w = resolveWindow(win);
  if (!w || w.dataset.animating) return;
  if (w.hasAttribute("no-maximize")) return;
  const wa = workingArea();
  const r = snapRectFor(region, wa);
  if (!r) return;
  // Toggle off when re-snapping to the same region.
  if (w.classList.contains("snapped") && windowHandle(w).snapRegion() === region) {
    restoreWindowRect(w);
    w.classList.remove("snapped");
    windowHandle(w).setSnapRegion(null);
    return;
  }
  if (!w.classList.contains("snapped") && !w.classList.contains("maximized")) {
    animationState(w).preMaxRect = { ...windowHandle(w).frameStyle() };
  }
  w.classList.remove("maximized");
  w.classList.add("snapped");
  windowHandle(w).setSnapRegion(region);
  windowHandle(w).setFrame({
    left: r.left,
    top: r.top,
    width: r.width,
    height: r.height,
  });
  if (!isMobile()) windowHandle(w).applyHeight(r.height);
  bringToFront(w);
}

// ── Frame intent binding (#627 / #874 W2) ────────────────────────────
// The window frame (sdk/gui/window-surface.ts) is pure mechanics: its
// titlebar buttons emit INTENTS and this module — which owns what close/
// minimize/maximize/snap actually mean (the dirty-check + before-close
// emit + close-policy override, the FLIP morph, the pre-max rect stash)
// — binds them at mount time, called from app-mount's `doMountWindow`.
// The frame used to lazy-import these functions itself; the dependency now
// points the right way.

// macOS-style split-screen tiling menu, opened on a right-click of the
// maximize button (moved here from the frame with the inversion — which
// regions exist and what each row does is this module's business; the
// frame only reports the button's anchor box).
const SNAP_MENU: Array<
  { separator: true } | { separator: false; region: string; label: string; icon: string }
> = [
  { separator: false, region: "left", label: "Tile Window Left", icon: "px-snap-left" },
  { separator: false, region: "right", label: "Tile Window Right", icon: "px-snap-right" },
  { separator: false, region: "top", label: "Tile Window Top", icon: "px-snap-top" },
  { separator: false, region: "bottom", label: "Tile Window Bottom", icon: "px-snap-bottom" },
  { separator: true },
  { separator: false, region: "top-left", label: "Top Left", icon: "px-snap-top-left" },
  { separator: false, region: "top-right", label: "Top Right", icon: "px-snap-top-right" },
  { separator: false, region: "bottom-left", label: "Bottom Left", icon: "px-snap-bottom-left" },
  {
    separator: false,
    region: "bottom-right",
    label: "Bottom Right",
    icon: "px-snap-bottom-right",
  },
];

function openWindowSnapMenu(
  win: WindowHandle,
  anchor: { left: number; top: number; height: number },
) {
  if (!win.canMaximize()) return;
  const maximized = win.flag("maximized");
  const region = win.snapRegion();
  // Lazy: the menu engine (and its Surface machinery) loads on the first
  // right-click, not at boot — this module sits in the eager boot graph.
  void Promise.all([import("../sdk/gui/menu.ts"), import("../sdk/gui/toolkit.ts")]).then(
    ([menu, { Icon }]) => {
      const snapItems: MenuItem[] = SNAP_MENU.map((item) =>
        "region" in item
          ? {
              label: item.label,
              icon: new Icon(item.icon.slice(3)),
              current: region === item.region,
              action: () => snapWindow(win, item.region),
            }
          : { separator: true },
      );
      const items: MenuItem[] = [
        {
          label: maximized ? "Restore" : "Maximize",
          icon: new Icon("expand"),
          current: maximized,
          action: () => toggleMaximize(win),
        },
        { separator: true },
        ...snapItems,
      ];
      menu.openMenu({ x: anchor.left, y: anchor.top + anchor.height + 2, items });
    },
  );
}

/**
 * Bind this module's actions onto a freshly-mounted window frame's intents.
 * Called by app-mount's `doMountWindow` for every window.
 */
export function bindWindowFrameActions(window: Window, frame: WindowHandle): void {
  window.onFrameEvent((event) => {
    if (event.type !== "intent") return;
    switch (event.intent.type) {
      case "close":
        void closeWindow(frame);
        break;
      case "minimize":
        minimizeWindow(frame);
        break;
      case "maximize":
        toggleMaximize(frame);
        break;
      case "snap-menu":
        openWindowSnapMenu(frame, event.intent.anchor);
        break;
    }
  });
}

// Restore a window's inline geometry to the rect stashed before it was
// maximized/snapped. Shared by unmaximizeWindow + snap toggle-off.
function restoreWindowRect(win: WindowEl) {
  const r = animationState(win).preMaxRect ?? {
    left: "",
    top: "",
    width: "",
    height: "",
  };
  windowHandle(win).setFrame({
    left: r.left || null,
    top: r.top || null,
    width: r.width || null,
    height: r.height || null,
  });
  if (!isMobile() && r.height) {
    windowHandle(win).applyHeight(parseFloat(r.height) || win.offsetHeight);
  }
  animationState(win).preMaxRect = null;
}
