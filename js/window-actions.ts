// Window lifecycle: close / minimize / restore / maximize / show / hide.
// Owns the FLIP morph that targets <cb-task-button> in the taskbar.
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
// Target element for the minimize FLIP is <cb-task-button> in the taskbar
// (falling back to the tray icon for tray-only apps like Egg).
//
// Bus signals emitted from this module (subscribers receive the cb-window):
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
import { isSupported as canHtmlCanvas } from "./html-canvas.ts";
import { animDuration } from "./anim-speed.ts";
import { WINDOW_SEL, closestWindow, isWindowEl } from "./window-manager/window-el.ts";
import { CalendarEventRecord } from "./apps/calendar/store.ts";
import { Task } from "./apps/tasks/store.ts";
import { DocWin } from "./document-window.ts";

const FADE_MS = 150;
const SHRINK_MS = 300;
export const SHOW_HIDE_MS = 500; // matches .fade-in transition in base.css

// Bus topics. Subscribers receive the cb-window element as the payload.
export const TOPIC_BEFORE_MINIMIZE = "cb.window.before-minimize";
export const TOPIC_BEFORE_CLOSE = "cb.window.before-close";
export const TOPIC_WINDOW_CLOSED = "cb.window.closed";

// ── Helpers ──────────────────────────────────────────────────────────

function clusterMembers(win: { getAttribute: (arg0: string) => any; }) {
  const group = win.getAttribute("group");
  return group ? [...document.querySelectorAll(`${WINDOW_SEL}[group="${group}"]`)] : [win];
}

function targetIdFor(win: { dataset: { taskId: any; }; }) {
  return win.dataset.taskId || null;
}

// FLIP morph target for this window. Prefers the task button; falls
// back to the tray icon for tray-only apps (Egg).
function taskButtonFor(win: { dataset: { trayId: any; }; }) {
  const id = targetIdFor(win);
  if (id) {
    const btn = document.querySelector(`cb-task-button[data-target="${id}"]`);
    if (btn) return btn;
  }
  if (win.dataset.trayId) {
    return document.querySelector(`cb-tray-icon[data-id="${win.dataset.trayId}"]`);
  }
  return null;
}

// ── FLIP morph ───────────────────────────────────────────────────────
// The whole window (contents included) shrinks as ONE composited layer —
// no fade, no layout reflow (transform never triggers layout) — landing on
// the task button's FULL footprint (non-uniform scale on both axes) so the
// post-morph hide is imperceptible. Restore plays the same morph in reverse.

function flipTransform(winRect: { left: number; width: number; top: number; height: number; }, targetRect: { left: number; width: number; top: number; height: number; }) {
  const dx = targetRect.left + targetRect.width / 2 - (winRect.left + winRect.width / 2);
  const dy = targetRect.top + targetRect.height / 2 - (winRect.top + winRect.height / 2);
  const scaleX = winRect.width ? targetRect.width / winRect.width : 0.1;
  const scaleY = winRect.height ? targetRect.height / winRect.height : 0.1;
  return `translate(${dx}px, ${dy}px) scale(${scaleX}, ${scaleY})`;
}

function animateToTarget(win: { getBoundingClientRect: () => any; dataset: { animating: string; }; style: { transformOrigin: string; transition: string; transform: string; }; offsetHeight: any; classList: { add: (arg0: string) => void; remove: (arg0: string) => void; }; }, targetRect: any, opts = {}) {
  const transform = flipTransform(win.getBoundingClientRect(), targetRect);
  const ms = animDuration(SHRINK_MS);

  win.dataset.animating = "1";
  win.style.transformOrigin = "center";
  win.style.transition = `transform ${ms}ms ease`;
  void win.offsetHeight;
  win.style.transform = transform;

  setTimeout(() => {
    win.classList.add("minimized");
    win.style.transform = "";
    win.style.transition = "";
    win.style.transformOrigin = "";
    delete win.dataset.animating;
    win.classList.remove("active");
    removeFromActiveStack(win);
    notifyWindowDeactivated(win);
    if (opts.onComplete) opts.onComplete();
  }, ms);
}

function animateFromTarget(win: { style: { transformOrigin: string; transition: string; transform: string; }; getBoundingClientRect: () => any; offsetHeight: any; dataset: { animating: any; }; }, targetRect: any, opts = {}) {
  const ms = animDuration(SHRINK_MS);
  win.style.transformOrigin = "center";
  win.style.transition = "none";
  win.style.transform = flipTransform(win.getBoundingClientRect(), targetRect);
  void win.offsetHeight;

  win.style.transition = `transform ${ms}ms ease`;
  win.style.transform = "";

  setTimeout(() => {
    win.style.transition = "";
    win.style.transform = "";
    win.style.transformOrigin = "";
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

// An opaque stand-in laid over a window while it's being captured, so the
// 2-frame capture-blank (the window detaches into an off-DOM canvas) is never
// seen. Match the window's fill + corner radius so the cover reads as the
// window itself momentarily losing its content, not a hole in the screen. Sits
// just below the genie stage (z 90000) so the warp overlay draws on top of it.
function makeWindowCover(win: Element, rect: { left: any; top: any; width: any; height: any; }) {
  const cs = getComputedStyle(win);
  let bg = cs.backgroundColor;
  if (!bg || bg === "transparent" || bg === "rgba(0, 0, 0, 0)") {
    bg = "var(--bg-window)";
  }
  const cover = document.createElement("div");
  cover.style.cssText =
    `position:fixed;left:${rect.left}px;top:${rect.top}px;` +
    `width:${rect.width}px;height:${rect.height}px;margin:0;pointer-events:none;` +
    `z-index:89999;background:${bg};border-radius:${cs.borderRadius};` +
    `box-shadow:${cs.boxShadow}`;
  return cover;
}

async function genieMinimize(win: { getBoundingClientRect: any; _genieSnapshot?: any; }, targetRect: DOMRect, members: any[], onComplete: { (): void; (): void; }) {
  const { runGenie } = await import("./window-effects/genie.ts");
  const rect = win.getBoundingClientRect();
  // captureWindow detaches the live window into an off-DOM canvas for two
  // frames to settle a paint record — during which the window is NOT painted
  // at its spot (the layoutsubtree canvas doesn't render its child), so the
  // window would visibly blink out before the warp. Lay an opaque cover over
  // the window's footprint first; the capture then blanks behind it, and the
  // genie overlay (z 90000) is primed ON TOP of the cover before we drop it,
  // so there's never a see-through gap.
  const cover = makeWindowCover(win, rect);
  document.body.appendChild(cover);
  try {
    const snapshot = await import("./html-canvas.ts").then((m) => m.captureWindow(win, { rect }));
    if (!snapshot) return false;
    // Stash the snapshot so restore can pour the SAME pixels back out of the
    // dock without re-capturing (a re-capture would flash the full window).
    win._genieSnapshot = snapshot;
    await runGenie(win, targetRect, "minimize", {
      snapshot,
      // Hide the live window only once the overlay's opening frame is up, so it
      // never blinks at full size before the warp. The overlay is already drawn
      // (drawAt(0)) by the time this fires, so dropping the cover here reveals
      // the overlay's pixel-perfect window, not a gap.
      onPrimed: () => {
        for (const m of members) m.style.visibility = "hidden";
        cover.remove();
      },
    });
  } finally {
    cover.remove(); // safety net if onPrimed never fired (capture failed / threw)
  }
  for (const m of members) {
    m.classList.add("minimized");
    m.style.visibility = "";
    m.classList.remove("active");
    removeFromActiveStack(m);
    notifyWindowDeactivated(m);
  }
  if (onComplete) onComplete();
  return true;
}

async function genieRestore(win: { _genieSnapshot: null; }, targetRect: DOMRect, members: any[], onComplete: { (): void; (): void; }) {
  // Reuse the snapshot captured at minimize — the window is display:none now,
  // and capturing it requires it to be on-screen-visible (which would flash).
  const snapshot = win._genieSnapshot;
  if (!snapshot) return false; // FLIP-minimized or reloaded → caller falls back
  const { runGenie } = await import("./window-effects/genie.ts");
  // Un-minimize but keep the live window invisible (laid out, not painted)
  // until the genie finishes; the overlay shows the warp meanwhile.
  for (const m of members) {
    m.classList.remove("minimized");
    m.style.visibility = "hidden";
  }
  await runGenie(win, targetRect, "restore", {
    snapshot,
    rect: snapshot.rect,
    // Reveal the live window while the overlay still shows the final (full)
    // frame, then the overlay tears down — no gap.
    onFinish: () => {
      for (const m of members) m.style.visibility = "";
    },
  });
  win._genieSnapshot = null;
  if (onComplete) onComplete();
  return true;
}

// ── Show / hide (no animation, just fade via .visible class) ─────────

// Show a window cluster. `bringToFront` defaults to true (matches every
// existing caller — most "show" gestures want focus). Pass `false` for
// background-notification flows (e.g. an incoming IM auto-opens its
// window without stealing focus from whatever the user is doing; the
// taskbar button pulses via requestAttention instead).
export function showWindowGroup(lead: unknown, { bringToFront: doBringToFront = true } = {}) {
  const members = clusterMembers(lead);
  for (const m of members) {
    // Subordinate panels the user explicitly closed (via their own X)
    // stay hidden when the cluster is re-shown — toggling them back is
    // a deliberate action via the lead window's panel-toggle controls.
    if (m.dataset.userClosed) continue;
    if (m._hideTimer) {
      clearTimeout(m._hideTimer);
      m._hideTimer = null;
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

// Mark a window as requesting attention. The taskbar button pulses
// (cb-task-button.attention in sdk/gui/taskbar.ts, formerly cb-taskbar.css)
// until the window is activated, at which point the attribute is cleared
// by bringToFront in window-manager. Use for events that should surface
// non-intrusively (e.g. Buzz: incoming IM while the window isn't focused).
export function requestAttention(winOrChild: HTMLElement) {
  const win = !winOrChild ? null : isWindowEl(winOrChild) ? winOrChild : closestWindow(winOrChild);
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
export function setWindowDirty(winOrChild: DocWin, isDirty = true) {
  const win = !winOrChild ? null : isWindowEl(winOrChild) ? winOrChild : closestWindow(winOrChild);
  if (!win) return;
  if (isDirty) win.setAttribute("data-dirty", "1");
  else win.removeAttribute("data-dirty");
}

function clusterHasDirty(win: any) {
  return clusterMembers(win).some((m) => m.hasAttribute("data-dirty"));
}

function confirmDiscardChanges(win: { getAttribute: (arg0: string) => any; }) {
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
export function hideWindowGroup(win: unknown, opts = {}) {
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
    if (m._hideTimer) {
      clearTimeout(m._hideTimer);
      m._hideTimer = null;
    }
    m.classList.remove("visible");
    m.classList.remove("active");
    removeFromActiveStack(m);
    notifyWindowDeactivated(m);
    // Add .minimized (display:none) only AFTER the fade-out completes,
    // so the window doesn't snap away mid-transition.
    m._hideTimer = setTimeout(() => {
      m.classList.add("minimized");
      m._hideTimer = null;
    }, SHOW_HIDE_MS);
  }
  // Defer focus promotion until the fade-out finishes. Activating the
  // next window mid-fade flashes its .active chrome on top of the still-
  // visible closing window — reads as the focus jumping early.
  setTimeout(focusPrevious, SHOW_HIDE_MS);
  // Defer the auto-quit emit until the fade finishes. Otherwise the
  // registry's listener (which does w.remove() if the app's footprint
  // is empty) yanks the cb-window mid-fade — user sees the window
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
export function destroyWindowGroup(win: unknown) {
  if (!win || win.dataset.animating) return;
  // If this is a modal or sheet window, tear down its host chrome (the
  // <dialog> + ::backdrop, or the sheet dim over the parent). Without this,
  // closing by any generic path (× button, closeWindow, killApp) removes the
  // cb-window but leaves the backdrop/dim behind. dialog.js's own buttons call
  // these teardowns directly; this covers every other close path.
  /** @type {any} */ (win)._modalTeardown?.();
  /** @type {any} */ (win)._sheetTeardown?.();
  const members = clusterMembers(win);
  for (const m of members) {
    m.dataset.closed = "1";
    if (m._hideTimer) {
      clearTimeout(m._hideTimer);
      m._hideTimer = null;
    }
    m.classList.remove("visible");
    m.classList.remove("active");
    removeFromActiveStack(m);
    notifyWindowDeactivated(m);
  }
  setTimeout(() => {
    for (const m of members) m.remove();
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
function notifyWindowClosed(win: { app?: any; label?: any; group?: any; path?: any; id?: any; key?: string; chan?: string; nick?: any; text?: string; buddy?: string; envelope?: { receivedAt: number; readAt: any; from: string; to: string; msgId: string; sig: string; fromName?: string; v?: number; toName?: string; subject?: string; body?: string; sentAt?: number; attempts?: number; kind?: string; }; msgId?: string; from?: string; subject?: string; body?: string; kind?: string; event?: CalendarEventRecord; task?: Task | { id: string; text: string; done?: boolean; due?: string | null; createdAt?: number; completedAt?: number | null; }; enabled?: boolean; gateway?: string; cidr?: any; ports?: { id: string; mac: string; attached: boolean; waiting: boolean; }[]; services?: { port: number; label: string; listening: boolean; }[]; leases?: { mac: string; ip: string; hostname: any; }[]; }) {
  busEmit(TOPIC_WINDOW_CLOSED, win);
}

// ── Public lifecycle ─────────────────────────────────────────────────

// Close the window the X button is part of. Confirms first if the
// cluster has unsaved changes (so TOPIC_BEFORE_CLOSE listeners don't fire on
// a cancelled close), fires the topic, then destroys the window (or runs
// the app's _closeAction override). The dialog is async, so a dirty
// cluster defers the rest of the close until the user responds.
//
// Returns Promise<boolean>: true if the close proceeded, false if the
// user cancelled a prompt (or the window was mid-animation). The X
// button ignores the result; quitApp() awaits it to abort on cancel.
export function closeWindow(winOrChild: unknown) {
  const win = isWindowEl(winOrChild) ? winOrChild : closestWindow(winOrChild);
  if (!win || win.dataset.animating) return Promise.resolve(false);
  // Closing a non-lead group member dismisses just THAT panel (e.g.
  // hiding Amp's Timeline without tearing down the whole cluster).
  // The data-user-closed flag survives subsequent cluster minimize /
  // restore cycles so the panel stays hidden until explicitly reopened.
  const isSubordinate = win.hasAttribute("group") && !win.hasAttribute("group-lead");
  const finish = () => {
    busEmit(TOPIC_BEFORE_CLOSE, win);
    // Apps override the default DESTROY by setting _closeAction at mount
    // time (mountWindow's onClose option): Amp quits the whole app;
    // tray-resident apps (Mail, Calendar, Egg, …) hide so they keep
    // running in the background; document apps delete their draft first.
    if (typeof win._closeAction === "function") {
      win._closeAction(win);
      return;
    }
    // Closing a subordinate cluster panel just hides that one panel (the
    // lead stays up). Closing a lead / standalone window destroys it.
    if (isSubordinate) hideSingleWindow(win);
    else destroyWindowGroup(win);
  };
  // _closePrompt is authoritative when set — it represents the app's
  // own confirm-on-close (e.g. document windows asking "delete this
  // draft?"). Skip the generic dirty-cluster discard-changes prompt so
  // the user doesn't get asked twice for the same gesture.
  if (typeof win._closePrompt === "function") {
    return Promise.resolve(win._closePrompt(win)).then((ok) => {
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
export function hideSingleWindow(win) {
  if (!win) return;
  win.dataset.userClosed = "1";
  win.dataset.closed = "1";
  if (win._hideTimer) {
    clearTimeout(win._hideTimer);
    win._hideTimer = null;
  }
  win.classList.remove("visible");
  win.classList.remove("active");
  removeFromActiveStack(win);
  notifyWindowDeactivated(win);
  win._hideTimer = setTimeout(() => {
    win.classList.add("minimized");
    win._hideTimer = null;
  }, FADE_MS);
  if (win.getAttribute("group")) saveClusterOpenState(win.getAttribute("group"));
}

// Reverse of hideSingleWindow: bring a single member back to visible
// without disturbing the rest of the cluster.
export function showSingleWindow(win) {
  if (!win) return;
  if (win._hideTimer) {
    clearTimeout(win._hideTimer);
    win._hideTimer = null;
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
  const win = isWindowEl(winOrChild) ? winOrChild : closestWindow(winOrChild);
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
        ? [...document.querySelectorAll(`${WINDOW_SEL}[group="${groupName}"]`)]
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
  const cluster = group ? [...document.querySelectorAll(`${WINDOW_SEL}[group="${group}"]`)] : [win];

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

  // Genie warp when html-in-canvas is available; FLIP otherwise.
  if (canHtmlCanvas()) {
    win.dataset.animating = "1";
    genieMinimize(win, targetRect, animMembers, finishMinimize).then((ok) => {
      delete win.dataset.animating;
      if (!ok) flipMinimize(animMembers, targetRect, finishMinimize);
    });
    return;
  }
  flipMinimize(animMembers, targetRect, finishMinimize);
}

function flipMinimize(animMembers: string | any[], targetRect: DOMRect, onDone: { (): void; (): void; (): void; }) {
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
export function restoreWindow(winOrId: HTMLElement) {
  let win;
  if (typeof winOrId === "string") {
    win = document.querySelector(`${WINDOW_SEL}[data-min-id="${winOrId}"]`);
  } else {
    win = winOrId;
  }
  if (!win || win.dataset.animating) return;

  const button = taskButtonFor(win);

  const group = win.hasAttribute("group-lead") ? win.getAttribute("group") : null;
  const cluster = group ? [...document.querySelectorAll(`${WINDOW_SEL}[group="${group}"]`)] : [win];

  for (const m of cluster) {
    if (m.dataset.userClosed) continue; // stay hidden across restore
    m.dataset.animating = "1";
    delete m.dataset.closed;
    m.classList.remove("minimized");
  }
  bringToFront(win);

  if (!button) {
    // No animation target; just unhide.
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
  if (canHtmlCanvas() && win._genieSnapshot) {
    for (const m of animMembers) m.style.visibility = "hidden";
    genieRestore(win, targetRect, animMembers, finishRestore).then((ok) => {
      if (!ok) {
        for (const m of animMembers) m.style.visibility = "";
        flipRestore(animMembers, targetRect, finishRestore);
      }
    });
    return;
  }
  flipRestore(animMembers, targetRect, finishRestore);
}

function flipRestore(animMembers: string | any[], targetRect: DOMRect, onDone: { (): void; (): void; (): void; }) {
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
// off-screen). Falls back to an instant apply when html-in-canvas is
// unavailable or the snapshot can't be taken. Fire-and-forget.
async function morphResize(win: { getBoundingClientRect: any; dataset?: any; style?: any; }, applyGeometry: { (): void; (): void; (): void; }) {
  const { captureWindow } = await import("./html-canvas.ts");
  const fromRect = win.getBoundingClientRect();
  const snap = await captureWindow(win, { rect: fromRect });
  if (!snap) {
    applyGeometry();
    bringToFront(win);
    return;
  }
  win.dataset.animating = "1";
  win.style.visibility = "hidden";
  applyGeometry();
  const toRect = win.getBoundingClientRect();

  const canvas = snap.canvas;
  canvas.style.cssText =
    `position:fixed;left:${fromRect.left}px;top:${fromRect.top}px;` +
    `width:${fromRect.width}px;height:${fromRect.height}px;` +
    `transform-origin:top left;pointer-events:none;z-index:90000;margin:0`;
  document.body.appendChild(canvas);

  const sx = toRect.width / fromRect.width;
  const sy = toRect.height / fromRect.height;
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
  delete win.dataset.animating;
  bringToFront(win);
  canvas.remove();
}

export function toggleMaximize(winOrChild: { classList: { contains: (arg0: string) => any; }; hasAttribute: (arg0: string) => any; getAttribute: (arg0: string) => any; }) {
  const win = isWindowEl(winOrChild) ? winOrChild : closestWindow(winOrChild);
  if (!win || win.dataset.animating) return;
  if (win.hasAttribute("no-maximize")) return;
  if (win.classList.contains("maximized")) unmaximizeWindow(win);
  else maximizeWindow(win);
}

export function maximizeWindow(win: HTMLElement) {
  if (win.classList.contains("maximized")) return;
  // Preserve the pre-snap rect when maximizing a snapped window — its
  // _preMaxRect already holds the original floating geometry, so don't
  // overwrite it with the snapped rect.
  if (!win.classList.contains("snapped")) {
    win._preMaxRect = {
      left: win.style.left,
      top: win.style.top,
      width: win.style.width,
      height: win.style.height,
    };
  }
  win.classList.remove("snapped");
  delete win.dataset.snapRegion;
  const wa = workingArea();
  const apply = () => {
    win.classList.add("maximized");
    win.style.left = wa.left + "px";
    win.style.top = wa.top + "px";
    win.style.width = wa.width + "px";
    win.style.height = wa.height + "px";
    // On mobile we hide chrome and rely on cb-body's flex: 1 1 auto to fill
    // the window. applyHeight forces explicit pixel heights on inner
    // scroll/grid elements based on chrome offsets — but the cb-toolbar /
    // cb-statusbar selectors don't match per-app toolbars (e.g.
    // .cb-filer-toolbar), so the math undershoots and the grid renders
    // half-size. Skip it; flex layout sizes correctly without help.
    if (!isMobile() && typeof win.applyHeight === "function") win.applyHeight(wa.height);
  };
  // Genie-style morph when html-in-canvas is available (desktop only); instant
  // otherwise.
  if (canHtmlCanvas() && !isMobile()) morphResize(win, apply);
  else {
    apply();
    bringToFront(win);
  }
}

export function unmaximizeWindow(win) {
  if (!win.classList.contains("maximized")) return;
  const apply = () => {
    restoreWindowRect(win);
    win.classList.remove("maximized");
  };
  if (canHtmlCanvas() && !isMobile()) morphResize(win, apply);
  else apply();
}

// ── Snap / split-screen tiling ───────────────────────────────────────
// macOS-style window tiling: snap the window to a half or quarter of the
// working area. Like maximize, the pre-snap rect is stashed (in the same
// _preMaxRect slot, since a window is either floating, maximized, OR
// snapped) so a later restore returns the window to its previous size.
// The region is recorded in dataset.snapRegion so the window-manager can
// re-tile it when the working area changes (viewport resize / struts).

export function snapWindow(win: any, region: any) {
  const w = isWindowEl(win) ? win : closestWindow(win);
  if (!w || w.dataset.animating) return;
  if (w.hasAttribute("no-maximize")) return;
  const wa = workingArea();
  const r = snapRectFor(region, wa);
  if (!r) return;
  // Toggle off when re-snapping to the same region.
  if (w.classList.contains("snapped") && w.dataset.snapRegion === region) {
    restoreWindowRect(w);
    w.classList.remove("snapped");
    delete w.dataset.snapRegion;
    return;
  }
  if (!w.classList.contains("snapped") && !w.classList.contains("maximized")) {
    w._preMaxRect = {
      left: w.style.left,
      top: w.style.top,
      width: w.style.width,
      height: w.style.height,
    };
  }
  w.classList.remove("maximized");
  w.classList.add("snapped");
  w.dataset.snapRegion = region;
  w.style.left = r.left + "px";
  w.style.top = r.top + "px";
  w.style.width = r.width + "px";
  w.style.height = r.height + "px";
  if (!isMobile() && typeof w.applyHeight === "function") w.applyHeight(r.height);
  bringToFront(w);
}

// Restore a window's inline geometry to the rect stashed before it was
// maximized/snapped. Shared by unmaximizeWindow + snap toggle-off.
function restoreWindowRect(win: { _preMaxRect: {}; style: { left: any; top: any; width: any; height: any; }; applyHeight: (arg0: any) => void; offsetHeight: any; }) {
  const r = win._preMaxRect || {};
  win.style.left = r.left || "";
  win.style.top = r.top || "";
  win.style.width = r.width || "";
  win.style.height = r.height || "";
  if (typeof win.applyHeight === "function" && r.height) {
    win.applyHeight(parseFloat(r.height) || win.offsetHeight);
  }
  delete win._preMaxRect;
}
