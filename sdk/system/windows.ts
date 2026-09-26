import { desktopEnvironment } from "./environment/internal/ui-environment.ts";
// Window lifecycle policy. Native frame realization and animation live below
// this module; this file decides which semantic operation applies to a Window.

import {
  bringToFront,
  focusPrevious,
  listWindowHandles,
  notifyWindowDeactivated,
  removeFromActiveStack,
  snapRectFor,
  windowRegistration,
  workingArea,
} from "./windows/internal/index.ts";
import { saveClusterOpenState } from "./windows/internal/cluster.ts";
import { confirmDialog } from "./dialog.ts";
import { isMobile } from "./environment/internal/mobile.ts";
import { emit as busEmit } from "./bus.ts";
import { closeEffect, cyberFx, fxEnabled } from "./appearance/internal/window-effects.ts";
import { readLocalStorage } from "../platform/storage.ts";
import { WindowHandle } from "../platform/window.ts";
import {
  applyFrameStateFor,
  captureFrameStateFor,
  frameStateFor,
  nativeWindowHandle,
  semanticWindowForHandle,
} from "./windows/internal/semantic-window.ts";
import {
  clearWindowAnimationState,
  windowAnimationState,
} from "./windows/internal/window-state.ts";
import { getWindowClosePrompt } from "./windows/internal/window-policy-state.ts";
import { desktopWindows } from "./windows/internal/browser-desktop-window-system.ts";
import type { DesktopWindowCloseOperation } from "./windows/internal/desktop-window-system.ts";
import { windowEffects } from "../platform/renderer/window-effects.ts";
import type { WindowEffectsHost, WindowEffectRect } from "../platform/renderer/window-effects.ts";
import type { Window } from "../gui/toolkit.ts";
import type { MenuItem } from "../gui/menu.ts";
import { TOPIC_BEFORE_CLOSE } from "./windows/internal/window-system-events.ts";
const FADE_MS = 150;
export const SHOW_HIDE_MS = 500;
/** A closing window's fade-out (half of SHOW_HIDE_MS — see the compositor's
 *  WINDOW_FADE_OUT_MS and the frame CSS); the frame is removed when it ends. */
const CLOSE_MS = 250;
export const TOPIC_BEFORE_MINIMIZE = "yore.window.before-minimize";
export { TOPIC_BEFORE_CLOSE };
export { TOPIC_WINDOW_CLOSED } from "./windows/internal/window-close-events.ts";
export const TOPIC_WINDOW_RESTORED = "yore.window.restored";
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
  return windowAnimationState(requiredSemanticWindow(win));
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
  const semanticLead = requiredSemanticWindow(lead);
  const shown = desktopWindows.show(semanticLead, { bringToFront: shouldBringToFront });
  playRevealEffect(shown);
  const group = lead.group();
  if (group) import("./windows/internal/cluster.ts").then((module) => module.reflowCluster(group));
}

/**
 * The arrival animation — the close fade's tilt in reverse, or the
 * interlaced bands while Cyber FX is on — for windows that just became
 * visible (a fresh mount, or a re-show). Under hosts the effects host plays
 * it from a snapshot; elsewhere the frame's own `.fade-in` transition
 * already draws the plain arrival, so this is a no-op.
 * Sheets and genie restores own their own arrival and must not call this.
 */
export function playRevealEffect(values: readonly WindowIdentity[]): void {
  if (values.length) busEmit(TOPIC_WINDOW_REVEALED, values);
  if (!values.length || isMobile()) {
    if (values.length) revealDbg("policy-skip", { mobile: isMobile() });
    return;
  }
  const host = effects();
  if (!host.hostsEnabled()) {
    revealDbg("policy-skip", { reason: "hosts-off", n: values.length });
    return;
  }
  revealDbg("policy-play", { n: values.length });
  void host.reveal(
    values.map((value) => native(value)),
    cyberFx() ? "interlace" : "fade",
  );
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
  const semanticWindow = requiredSemanticWindow(win);
  const registration = windowRegistration(semanticWindow);
  if (!registration) return;
  if (win.flag("animating")) return;
  if (!opts.skipDirtyCheck && clusterHasDirty(win)) {
    void confirmDiscardChanges(win).then((ok) => {
      if (ok) hideWindowGroup(win, { skipDirtyCheck: true });
    });
    return;
  }
  if (!registration.current()) return;
  desktopWindows.hide(semanticWindow);
}

function realizeDetachedClose(
  operation: DesktopWindowCloseOperation,
  opts: { origin?: WindowEffectRect | null },
): void {
  const semanticMembers = [...operation.windows];
  if (!semanticMembers.length || !operation.current()) return;
  const members = semanticMembers.map(nativeWindowHandle);
  const leadRegistration = desktopWindows.registration(semanticMembers[0]);
  if (!leadRegistration?.current()) return;
  const host = effects();
  if (host.hostsEnabled() && !isMobile()) host.dissolve(closeEffect(), members, opts.origin);
  leadRegistration.delay(CLOSE_MS, () => {
    if (!operation.current()) return;
    for (const member of semanticMembers) clearWindowAnimationState(member);
    if (!operation.current()) return;

    const stops: Array<() => void> = [];
    let settled = false;
    const stopWatching = () => {
      for (const stop of stops.splice(0)) stop();
    };
    const settleAfterEveryMount = () => {
      if (settled) return;
      if (!operation.settle()) return;
      settled = true;
      stopWatching();
    };
    for (let index = 0; index < members.length; index++) {
      const member = members[index];
      const semantic = semanticMembers[index];
      stops.push(member.onDisconnect(settleAfterEveryMount));
      const registration = desktopWindows.registration(semantic);
      if (registration) stops.push(registration.onTerminal(settleAfterEveryMount));
    }
    for (const member of members) {
      if (!operation.current()) {
        stopWatching();
        return;
      }
      member.remove();
      settleAfterEveryMount();
    }
    settleAfterEveryMount();
  });
}

export function destroyWindowGroup(
  value: WindowIdentity,
  opts: { origin?: WindowEffectRect | null } = {},
): void {
  const win = native(value);
  const semanticWindow = requiredSemanticWindow(win);
  if (win.flag("animating")) return;
  win.takeModalTeardown()?.();
  win.takeSheetTeardown()?.();
  const operation = desktopWindows.prepareDetach(semanticWindow);
  if (operation) realizeDetachedClose(operation, opts);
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
  const finish = async () => {
    // Special browser-only surfaces still own a native dismissal action.
    // Normal application windows store this policy on their semantic Window.
    const action = win.closeAction();
    if (typeof action === "function") {
      const authorization = await desktopWindows.authorizeClose(requiredSemanticWindow(win));
      if (!authorization?.current()) return false;
      await action(win);
      return true;
    }
    const decision = await desktopWindows.prepareClose(requiredSemanticWindow(win));
    if (!decision) return false;
    if (decision.kind === "detach") realizeDetachedClose(decision.operation, opts);
    return true;
  };
  // A semantic prompt supersedes the generic native dirty prompt, matching
  // the existing policy order. DesktopWindowSystem executes that prompt and
  // owns its exact-registration cancellation.
  if (!getWindowClosePrompt(requiredSemanticWindow(win)) && clusterHasDirty(win)) {
    return confirmDiscardChanges(win).then((ok) => (ok ? finish() : false));
  }
  return finish();
}

export function hideSingleWindow(value: WindowIdentity): void {
  const win = native(value);
  if (!desktopWindows.hideMember(requiredSemanticWindow(win), FADE_MS)) return;
  win.setFlags({ userClosed: true });
  const group = win.group();
  if (group) saveClusterOpenState(group);
}

export function showSingleWindow(value: WindowIdentity): void {
  const win = native(value);
  if (!desktopWindows.showMember(requiredSemanticWindow(win))) return;
  win.setFlags({ userClosed: false });
  playRevealEffect([win]);
  const group = win.group();
  if (group) {
    saveClusterOpenState(group);
    if (win.flag("detached"))
      import("./windows/internal/cluster.ts").then((module) => {
        if (windowRegistration(win)?.current() && win.group() === group)
          module.reflowCluster(group);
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
    if (!isMobile()) void host.morphResize(win, apply).then(() => bringToFront(win));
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
    if (!isMobile()) void host.morphResize(win, apply);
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
  void Promise.all([import("../gui/menu.ts"), import("../gui/toolkit.ts")]).then(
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
