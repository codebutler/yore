import { desktopEnvironment } from "./ui-environment.ts";
// Window lifecycle policy. Native frame realization and animation live below
// this module; this file decides which semantic operation applies to a Window.

import {
  bringToFront,
  focusPrevious,
  listWindowHandles,
  notifyWindowDeactivated,
  removeFromActiveStack,
  snapRectFor,
  workingArea,
} from "./window-manager/index.ts";
import { saveClusterOpenState } from "./window-manager/cluster.ts";
import { confirmDialog } from "./dialog.ts";
import { isMobile } from "./mobile.ts";
import { emit as busEmit } from "./bus.ts";
import { closeEffect, cyberFx, fxEnabled } from "./window-effects/prefs.ts";
import { readLocalStorage } from "../sdk/platform/storage.ts";
import { prefersReducedMotion } from "../sdk/platform/preferences.ts";
import { WindowHandle } from "../sdk/platform/window.ts";
import {
  applyFrameStateFor,
  captureFrameStateFor,
  frameStateFor,
  nativeWindowHandle,
  semanticWindowForHandle,
} from "./window-manager/semantic-window.ts";
import { clearWindowAnimationState, windowAnimationState } from "./window-manager/window-state.ts";
import { getWindowClosePrompt } from "./window-manager/window-policy-state.ts";
import { windowEffects } from "../sdk/platform/renderer/window-effects.ts";
import type {
  WindowEffectsHost,
  WindowEffectRect,
} from "../sdk/platform/renderer/window-effects.ts";
import type { Window } from "../sdk/gui/toolkit.ts";
import type { MenuItem } from "../sdk/gui/menu.ts";

const FADE_MS = 150;
export const SHOW_HIDE_MS = 500;
/** A closing window's fade-out (half of SHOW_HIDE_MS — see the compositor's
 *  WINDOW_FADE_OUT_MS and the frame CSS); the frame is removed when it ends. */
const CLOSE_MS = 250;
export const TOPIC_BEFORE_MINIMIZE = "yore.window.before-minimize";
export const TOPIC_BEFORE_CLOSE = "yore.window.before-close";
export const TOPIC_WINDOW_CLOSED = "yore.window.closed";
export const TOPIC_WINDOW_RESTORED = "yore.window.restored";
/** Windows that just became visible — a fresh mount or a re-show (the
 *  arrival `playRevealEffect` animates). Payload: the revealed identities. */
export const TOPIC_WINDOW_REVEALED = "yore.window.revealed";

type WindowIdentity = WindowHandle | Window;

function native(value: WindowIdentity): WindowHandle {
  return nativeWindowHandle(value);
}

function clusterMembers(win: WindowHandle): WindowHandle[] {
  const group = win.group();
  return group ? listWindowHandles().filter((member) => member.group() === group) : [win];
}

function animationState(win: WindowHandle) {
  return windowAnimationState(win);
}

function effects(): WindowEffectsHost {
  return windowEffects();
}

function revealDbg(...args: unknown[]): void {
  if (readLocalStorage("yore.fx.revealDebug") === "1") console.log("[fx-reveal]", ...args);
}

function finishTarget(host: WindowEffectsHost, win: WindowHandle): void {
  host.clearMinimizeTarget(win);
}

function finishPlainMinimize(win: WindowHandle): void {
  for (const member of clusterMembers(win)) {
    if (member.flag("userClosed")) continue;
    const transition = applyFrameStateFor(member, { minimized: true, active: false });
    if (!transition.current()) continue;
    removeFromActiveStack(member);
    if (!transition.current()) continue;
    notifyWindowDeactivated(member);
  }
  focusPrevious();
}

export function showWindowGroup(
  value: WindowIdentity,
  { bringToFront: shouldBringToFront = true } = {},
): void {
  const lead = native(value);
  const members = clusterMembers(lead);
  const hidden = new Map<WindowHandle, ReturnType<typeof applyFrameStateFor>>();
  const arrivals: WindowHandle[] = [];
  for (const member of members) {
    if (member.flag("userClosed")) continue;
    const state = animationState(member);
    if (state.hideTimer) {
      clearTimeout(state.hideTimer);
      state.hideTimer = null;
    }
    if (isArrival(member)) arrivals.push(member);
    hidden.set(
      member,
      applyFrameStateFor(member, { closed: false, visible: false, minimized: false }),
    );
  }
  const shown: WindowHandle[] = [];
  for (const member of members) {
    if (!member.flag("userClosed") && hidden.get(member)?.current()) {
      member.settleVisibility();
      if (hidden.get(member)?.current()) {
        applyFrameStateFor(member, { visible: true });
        shown.push(member);
      }
    }
  }
  playRevealEffect(shown, { arrivals });
  if (shouldBringToFront) bringToFront(lead);
  const group = lead.group();
  if (group) import("./window-manager/cluster.ts").then((module) => module.reflowCluster(group));
}

/** Windows that have been on screen at least once (a mount that starts
 *  minimized has not). */
const everShown = new WeakSet<WindowHandle>();

/**
 * Whether showing `win` now is an ARRIVAL — its first time on screen, or a
 * reopen after it was closed (a tray app's window) — rather than a re-show
 * of a window that was minimized or is already up. Read before the show
 * writes its frame state.
 */
function isArrival(win: WindowHandle): boolean {
  const seen = everShown.has(win);
  const { closed } = frameStateFor(win);
  revealDbg("arrival?", win.name(), { seen, closed });
  return !seen || closed;
}

/**
 * The arrival animation — the close fade's tilt in reverse, or the
 * interlaced bands while Cyber FX is on — for windows that just became
 * visible (a fresh mount, or a re-show). Under hosts the effects host plays
 * it from a snapshot; elsewhere the frame's own `.fade-in` transition
 * already draws the plain arrival.
 *
 * `arrivals` (a subset of `values`) are the windows arriving fresh rather
 * than re-shown; under Cyber FX their controls flicker on one by one after
 * the frame lands — with or without hosts. A re-show replays the frame's
 * arrival but not the panel build.
 * Sheets and genie restores own their own arrival and must not call this.
 */
export function playRevealEffect(
  values: readonly WindowIdentity[],
  { arrivals = [] }: { readonly arrivals?: readonly WindowIdentity[] } = {},
): void {
  const handles = values.map((value) => native(value));
  for (const win of handles) if (!frameStateFor(win).minimized) everShown.add(win);
  if (values.length) busEmit(TOPIC_WINDOW_REVEALED, values);
  if (!values.length || isMobile()) {
    if (values.length) revealDbg("policy-skip", { mobile: isMobile() });
    return;
  }
  const host = effects();
  const style = cyberFx() ? "interlace" : "fade";
  const arriving = new Set(arrivals.map((value) => native(value)));
  const staggered =
    cyberFx() && !prefersReducedMotion() ? handles.filter((win) => arriving.has(win)) : [];
  const plain = handles.filter((win) => !staggered.includes(win));
  if (!host.hostsEnabled() && !staggered.length) {
    revealDbg("policy-skip", { reason: "hosts-off", n: values.length });
    return;
  }
  revealDbg("policy-play", { n: values.length, staggered: staggered.length });
  if (plain.length && host.hostsEnabled()) void host.reveal(plain, style);
  if (staggered.length) void host.reveal(staggered, style, { staggerContents: true });
}

export function requestAttention(value: WindowIdentity): void {
  const win = native(value);
  if (frameStateFor(win).active && !frameStateFor(win).minimized) return;
  applyFrameStateFor(win, { attention: true });
}

export function setWindowDirty(value: WindowIdentity, dirty = true): void {
  native(value).setFlags({ dirty });
}

function clusterHasDirty(win: WindowHandle): boolean {
  return clusterMembers(win).some((member) => member.flag("dirty"));
}

function confirmDiscardChanges(win: WindowHandle): Promise<boolean> {
  // The canonical sheet: a question about ONE window's unsaved work, attached
  // to that window so every other window stays usable while it's up. (Off
  // screen — quitApp on a minimized window — openDialog falls back to modal.)
  return confirmDialog(`"${win.label()}" has unsaved changes. Close anyway?`, {
    parent: win,
    title: "Unsaved changes",
    okLabel: "Close",
    cancelLabel: "Cancel",
  }).then((value) => value === true);
}

export function hideWindowGroup(
  value: WindowIdentity,
  opts: { skipDirtyCheck?: boolean } = {},
): void {
  const win = native(value);
  if (win.flag("animating")) return;
  if (!opts.skipDirtyCheck && clusterHasDirty(win)) {
    void confirmDiscardChanges(win).then((ok) => {
      if (ok) hideWindowGroup(win, { skipDirtyCheck: true });
    });
    return;
  }
  const members = clusterMembers(win);
  const completed = new Map<WindowHandle, ReturnType<typeof applyFrameStateFor>>();
  for (const member of members) {
    const transition = applyFrameStateFor(member, {
      closed: true,
      visible: false,
      active: false,
    });
    if (!transition.current()) continue;
    removeFromActiveStack(member);
    notifyWindowDeactivated(member);
    const state = animationState(member);
    if (state.hideTimer) clearTimeout(state.hideTimer);
    const timer: ReturnType<typeof setTimeout> = setTimeout(() => {
      if (state.hideTimer === timer) state.hideTimer = null;
      if (transition.current())
        completed.set(member, applyFrameStateFor(member, { minimized: true }));
    }, SHOW_HIDE_MS);
    state.hideTimer = timer;
  }
  setTimeout(() => {
    if (
      members.length > 0 &&
      members.every((member) => completed.get(member)?.current() === true)
    ) {
      focusPrevious();
      if (members.every((member) => completed.get(member)?.current() === true))
        notifyWindowClosed(win);
    }
  }, SHOW_HIDE_MS);
}

export function destroyWindowGroup(
  value: WindowIdentity,
  opts: { origin?: WindowEffectRect | null } = {},
): void {
  const win = native(value);
  if (win.flag("animating")) return;
  win.takeModalTeardown()?.();
  win.takeSheetTeardown()?.();
  const members = clusterMembers(win);
  const host = effects();
  if (host.hostsEnabled() && !isMobile()) host.dissolve(closeEffect(), members, opts.origin);
  const expected = new Map<WindowHandle, ReturnType<typeof applyFrameStateFor>>();
  for (const member of members) {
    const transition = applyFrameStateFor(member, {
      closed: true,
      visible: false,
      active: false,
    });
    expected.set(member, transition);
    if (!transition.current()) continue;
    removeFromActiveStack(member);
    notifyWindowDeactivated(member);
  }
  setTimeout(() => {
    let complete = members.length > 0;
    let removed = 0;
    for (const member of members) {
      if (!expected.get(member)?.current()) {
        complete = false;
        continue;
      }
      clearWindowAnimationState(member);
      if (!expected.get(member)?.current()) {
        complete = false;
        continue;
      }
      member.remove();
      removed++;
    }
    if (complete && removed === members.length) {
      notifyWindowClosed(win);
      focusPrevious();
    }
  }, CLOSE_MS);
}

function notifyWindowClosed(win: WindowHandle): void {
  busEmit(TOPIC_WINDOW_CLOSED, win);
}

/**
 * Close a window through its close policy. `origin` is the control that asked
 * for the close (viewport px) — the close effect starts from it.
 */
export function closeWindow(
  value: WindowIdentity,
  opts: { origin?: WindowEffectRect | null } = {},
): Promise<boolean> {
  const win = native(value);
  if (win.flag("animating")) return Promise.resolve(false);
  const subordinate = win.group() !== null && !win.clusterLead();
  const finish = () => {
    busEmit(TOPIC_BEFORE_CLOSE, win);
    const action = win.closeAction();
    if (typeof action === "function") action(win);
    else if (subordinate) hideSingleWindow(win);
    else destroyWindowGroup(win, { origin: opts.origin });
  };
  const prompt = getWindowClosePrompt(win);
  if (prompt) return prompt().then((ok) => (ok ? (finish(), true) : false));
  if (clusterHasDirty(win)) {
    return confirmDiscardChanges(win).then((ok) => (ok ? (finish(), true) : false));
  }
  finish();
  return Promise.resolve(true);
}

export function hideSingleWindow(value: WindowIdentity): void {
  const win = native(value);
  const state = animationState(win);
  win.setFlags({ userClosed: true });
  const transition = applyFrameStateFor(win, { closed: true, visible: false, active: false });
  if (!transition.current()) return;
  if (state.hideTimer) clearTimeout(state.hideTimer);
  removeFromActiveStack(win);
  notifyWindowDeactivated(win);
  const timer: ReturnType<typeof setTimeout> = setTimeout(() => {
    if (state.hideTimer === timer) state.hideTimer = null;
    if (transition.current()) applyFrameStateFor(win, { minimized: true });
  }, FADE_MS);
  state.hideTimer = timer;
  const group = win.group();
  if (group) saveClusterOpenState(group);
}

export function showSingleWindow(value: WindowIdentity): void {
  const win = native(value);
  const state = animationState(win);
  if (state.hideTimer) clearTimeout(state.hideTimer);
  win.setFlags({ userClosed: false });
  const arrival = isArrival(win);
  const hidden = applyFrameStateFor(win, { closed: false, visible: false, minimized: false });
  if (!hidden.current()) return;
  win.settleVisibility();
  if (!hidden.current()) return;
  const revealed = applyFrameStateFor(win, { visible: true });
  if (!revealed.current()) return;
  playRevealEffect([win], { arrivals: arrival ? [win] : [] });
  const raised = bringToFront(win);
  if (!raised?.current()) return;
  const group = win.group();
  if (group) {
    saveClusterOpenState(group);
    if (win.flag("detached"))
      import("./window-manager/cluster.ts").then((module) => {
        if (raised.current() && win.group() === group) module.reflowCluster(group);
      });
  }
}

export function minimizeWindow(value: WindowIdentity): void {
  const win = native(value);
  if (win.flag("animating")) return;
  {
    const host = effects();
    const target = host.minimizeTarget(win);
    if (!target) {
      busEmit(TOPIC_BEFORE_MINIMIZE, win);
      finishPlainMinimize(win);
      return;
    }
    busEmit(TOPIC_BEFORE_MINIMIZE, win);
    const members = clusterMembers(win).filter((member) => !member.flag("userClosed"));
    if (!members.length) {
      finishTarget(host, win);
      focusPrevious();
      return;
    }
    const expected = new Map(members.map((member) => [member, captureFrameStateFor(member)]));
    const done = () => {
      for (const member of members) {
        if (!expected.get(member)?.current()) continue;
        const transition = applyFrameStateFor(member, { minimized: true, active: false });
        if (!transition.current()) continue;
        removeFromActiveStack(member);
        if (!transition.current()) continue;
        notifyWindowDeactivated(member);
      }
      finishTarget(host, win);
      focusPrevious();
    };
    if (host.hostsEnabled() && fxEnabled("genie")) {
      win.setFlags({ animating: true });
      void host.genieMinimize(win, target, members, done).then((ok) => {
        if (!ok) host.flip(members, target, "minimize", done);
        win.setFlags({ animating: false });
      });
    } else host.flip(members, target, "minimize", done);
  }
}

/** Minimize every currently visible desktop window for the Show Desktop verb. */
export function minimizeAllWindows(): void {
  for (const frame of listWindowHandles()) {
    if (!frameStateFor(frame).minimized) minimizeWindow(frame);
  }
}

export function restoreWindow(value: string | WindowIdentity): void {
  const win =
    typeof value === "string"
      ? listWindowHandles().find((candidate) => candidate.minId() === value)
      : native(value);
  if (!win || win.flag("animating")) return;
  busEmit(TOPIC_WINDOW_RESTORED, win);
  {
    const host = effects();
    const members = clusterMembers(win).filter((member) => !member.flag("userClosed"));
    // A restore is on screen from here on — a later show is not an arrival.
    for (const member of members) everShown.add(member);
    for (const member of members) member.setFlags({ animating: true });
    bringToFront(win);
    const expected = new Map(
      members.map((member) => [
        member,
        applyFrameStateFor(member, { closed: false, minimized: false }),
      ]),
    );
    const target = host.minimizeTarget(win);
    if (!target) {
      for (const member of members) {
        if (!expected.get(member)?.current()) continue;
        member.setFlags({ animating: false });
        if (expected.get(member)?.current()) applyFrameStateFor(member, { visible: true });
      }
      finishTarget(host, win);
      return;
    }
    const done = () => {
      for (const member of members) {
        if (!expected.get(member)?.current()) continue;
        member.setFlags({ animating: false });
        if (expected.get(member)?.current()) applyFrameStateFor(member, { visible: true });
      }
      finishTarget(host, win);
    };
    if (host.hostsEnabled() && fxEnabled("genie")) {
      void host.genieRestore(win, target, members, done).then((ok) => {
        if (!ok) host.flip(members, target, "restore", done);
      });
    } else host.flip(members, target, "restore", done);
  }
}

export function toggleMaximize(value: WindowIdentity): void {
  const win = native(value);
  if (win.flag("animating") || !win.canMaximize()) return;
  if (frameStateFor(win).maximized) unmaximizeWindow(win);
  else maximizeWindow(win);
}

export function maximizeWindow(value: WindowIdentity): void {
  const win = native(value);
  if (frameStateFor(win).maximized || !win.canMaximize()) return;
  if (!win.flag("snapped")) {
    const { left, top, width, height } = requiredSemanticWindow(win).authoredGeometry();
    animationState(win).preMaxRect = { left, top, width, height };
  }
  win.setFlags({ snapped: false });
  applyFrameStateFor(win, { maximized: true });
  win.setSnapRegion(null);
  const wa = workingArea();
  const apply = () => {
    win.setFrame({ left: wa.left, top: wa.top, width: wa.width, height: wa.height });
    if (!isMobile()) win.applyHeight(wa.height);
  };
  {
    const host = effects();
    if (host.hostsEnabled() && !isMobile())
      void host.morphResize(win, apply).then(() => bringToFront(win));
    else {
      apply();
      bringToFront(win);
    }
  }
}

export function unmaximizeWindow(value: WindowIdentity): void {
  const win = native(value);
  if (!frameStateFor(win).maximized) return;
  const apply = () => {
    restoreWindowRect(win);
    applyFrameStateFor(win, { maximized: false });
  };
  {
    const host = effects();
    if (host.hostsEnabled() && !isMobile()) void host.morphResize(win, apply);
    else apply();
  }
}

export function snapWindow(value: WindowIdentity, region: string): void {
  const win = native(value);
  if (win.flag("animating") || !win.canMaximize()) return;
  const rect = snapRectFor(region, workingArea());
  if (!rect) return;
  if (win.flag("snapped") && win.snapRegion() === region) {
    restoreWindowRect(win);
    win.setFlags({ snapped: false });
    win.setSnapRegion(null);
    return;
  }
  if (!win.flag("snapped") && !frameStateFor(win).maximized) {
    const { left, top, width, height } = requiredSemanticWindow(win).authoredGeometry();
    animationState(win).preMaxRect = { left, top, width, height };
  }
  win.setFlags({ snapped: true });
  applyFrameStateFor(win, { maximized: false });
  win.setSnapRegion(region);
  win.setFrame({ left: rect.left, top: rect.top, width: rect.width, height: rect.height });
  if (!isMobile()) win.applyHeight(rect.height);
  bringToFront(win);
}

function restoreWindowRect(win: WindowHandle): void {
  const rect = animationState(win).preMaxRect ?? {
    left: null,
    top: null,
    width: null,
    height: null,
  };
  const semanticWindow = requiredSemanticWindow(win);
  semanticWindow.setGeometry(rect);
  animationState(win).preMaxRect = null;
}

function requiredSemanticWindow(win: WindowHandle): Window {
  const semanticWindow = semanticWindowForHandle(win);
  if (!semanticWindow) throw new Error("Window handle has no semantic Window");
  return semanticWindow;
}

const SNAP_MENU: Array<
  | { readonly separator: true }
  | {
      readonly separator: false;
      readonly region: string;
      readonly label: string;
      readonly icon: string;
    }
> = [
  { separator: false, region: "left", label: "Tile Window Left", icon: "px-snap-left" },
  { separator: false, region: "right", label: "Tile Window Right", icon: "px-snap-right" },
  { separator: false, region: "top", label: "Tile Window Top", icon: "px-snap-top" },
  { separator: false, region: "bottom", label: "Tile Window Bottom", icon: "px-snap-bottom" },
  { separator: true },
  { separator: false, region: "top-left", label: "Top Left", icon: "px-snap-top-left" },
  { separator: false, region: "top-right", label: "Top Right", icon: "px-snap-top-right" },
  { separator: false, region: "bottom-left", label: "Bottom Left", icon: "px-snap-bottom-left" },
  { separator: false, region: "bottom-right", label: "Bottom Right", icon: "px-snap-bottom-right" },
];

function openWindowSnapMenu(win: WindowHandle, anchor: WindowEffectRect): void {
  if (!win.canMaximize()) return;
  const maximized = frameStateFor(win).maximized;
  const region = win.snapRegion();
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
      menu.openMenu(
        {
          x: anchor.left,
          y: anchor.top + anchor.height + 2,
          items: [
            {
              label: maximized ? "Restore" : "Maximize",
              icon: new Icon("expand"),
              current: maximized,
              action: () => toggleMaximize(win),
            },
            { separator: true },
            ...snapItems,
          ],
        },
        desktopEnvironment(),
      );
    },
  );
}

export function bindWindowFrameActions(windowView: Window, frame: WindowHandle): void {
  windowView.onFrameEvent((event) => {
    if (event.type !== "intent") return;
    switch (event.intent.type) {
      case "close":
        void closeWindow(windowView, { origin: event.intent.anchor });
        break;
      case "minimize":
        minimizeWindow(windowView);
        break;
      case "maximize":
        toggleMaximize(windowView);
        break;
      case "snap-menu":
        openWindowSnapMenu(frame, event.intent.anchor);
        break;
    }
  });
}
