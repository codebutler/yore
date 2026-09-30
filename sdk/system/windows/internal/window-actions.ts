import { desktopEnvironment } from "../../environment/internal/ui-environment.ts";
// Window lifecycle policy. Native frame realization and animation live below
// this module; this file decides which semantic operation applies to a Window.

import { bringToFront, snapRectFor, workingArea } from "./index.ts";
import { saveClusterOpenState } from "./cluster.ts";
import { confirmDialog } from "../../dialog.ts";
import { isMobile } from "../../environment/internal/mobile.ts";
import { emit as busEmit } from "../../bus.ts";
import { closeEffect, cyberFx, fxEnabled } from "../../appearance/internal/window-effects.ts";
import { readLocalStorage } from "../../../platform/storage.ts";
import { WindowHandle } from "../../../platform/window.ts";
import { semanticWindowHandle, semanticWindowForHandle } from "./semantic-window.ts";
import { clearWindowAnimationState, windowAnimationState } from "./window-state.ts";
import {
  getWindowClosePrompt,
  isWindowUserClosed,
  isWindowDocumentEdited,
  setWindowDocumentEdited,
} from "./window-policy-state.ts";
import type { DesktopWindowCloseOperation, DesktopWindowSystem } from "./desktop-window-system.ts";
import { windowEffects } from "../../../platform/renderer/window-effects.ts";
import type {
  WindowEffectsHost,
  WindowEffectRect,
} from "../../../platform/renderer/window-effects.ts";
import type { Window } from "../../../gui/toolkit.ts";
import type { MenuItem } from "../../../gui/menu.ts";
import {
  TOPIC_BEFORE_MINIMIZE,
  TOPIC_WINDOW_RESTORED,
  TOPIC_WINDOW_REVEALED,
} from "./window-system-events.ts";
const FADE_MS = 150;
/** A closing window's fade-out (half of SHOW_HIDE_MS — see the compositor's
 *  WINDOW_FADE_OUT_MS and the frame CSS); the frame is removed when it ends. */
const CLOSE_MS = 250;

type WindowIdentity = WindowHandle | Window;

export function createWindowActions(windowSystem: DesktopWindowSystem) {
  function semantic(value: WindowIdentity): Window {
    if (!(value instanceof WindowHandle)) return value;
    const win = semanticWindowForHandle(value);
    if (!win) throw new Error("Window handle has no semantic Window");
    return win;
  }

  function clusterMembers(win: Window): readonly Window[] {
    return windowSystem.members(win);
  }

  function animationState(win: Window) {
    return windowAnimationState(win);
  }

  function animating(win: Window): boolean {
    return semanticWindowHandle(win)?.flag("animating") ?? animationState(win).animating;
  }

  function setAnimating(win: Window, value: boolean): void {
    animationState(win).animating = value;
    semanticWindowHandle(win)?.setFlags({ animating: value });
  }

  function snapRegion(win: Window): string | null {
    const frame = semanticWindowHandle(win);
    return frame
      ? frame.flag("snapped")
        ? frame.snapRegion()
        : null
      : animationState(win).snapRegion;
  }

  function setSnapRegion(win: Window, region: string | null): void {
    animationState(win).snapRegion = region;
    const frame = semanticWindowHandle(win);
    frame?.setFlags({ snapped: region !== null });
    frame?.setSnapRegion(region);
  }

  function effectMembers(windows: readonly Window[]): WindowHandle[] {
    return windows
      .map(semanticWindowHandle)
      .filter((frame): frame is WindowHandle => frame !== null);
  }

  function effects(): WindowEffectsHost {
    return windowEffects();
  }

  function revealDbg(...args: unknown[]): void {
    if (readLocalStorage("yore.fx.revealDebug") === "1") console.log("[fx-reveal]", ...args);
  }

  function finishTarget(host: WindowEffectsHost, win: Window): void {
    const frame = semanticWindowHandle(win);
    if (frame) host.clearMinimizeTarget(frame);
  }

  function finishPlainMinimize(win: Window): void {
    const members = clusterMembers(win);
    windowSystem.minimize(win);
    for (const member of members) {
      if (!isWindowUserClosed(member) && member.frameState().minimized)
        windowSystem.notifyDeactivated(member);
    }
  }

  function showWindowGroup(
    value: WindowIdentity,
    { bringToFront: shouldBringToFront = true } = {},
  ): void {
    const lead = semantic(value);
    const semanticLead = lead;
    const shown = windowSystem.show(semanticLead, { bringToFront: shouldBringToFront });
    playRevealEffect(shown);
    const group = lead.group();
    if (group) import("./cluster.ts").then((module) => module.reflowCluster(group));
  }

  /**
   * The arrival animation — the close fade's tilt in reverse, or the
   * interlaced bands while Cyber FX is on — for windows that just became
   * visible (a fresh mount, or a re-show). Under hosts the effects host plays
   * it from a snapshot; elsewhere the frame's own `.fade-in` transition
   * already draws the plain arrival, so this is a no-op.
   * Sheets and genie restores own their own arrival and must not call this.
   */
  function playRevealEffect(values: readonly WindowIdentity[]): void {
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
    void host.reveal(effectMembers(values.map(semantic)), cyberFx() ? "interlace" : "fade");
  }

  function requestAttention(value: WindowIdentity): void {
    const win = semantic(value);
    if (win.frameState().active && !win.frameState().minimized) return;
    win.applyFrameState({ attention: true });
  }

  function setWindowDirty(value: WindowIdentity, dirty = true): void {
    const win = semantic(value);
    setWindowDocumentEdited(win, dirty);
    semanticWindowHandle(win)?.setFlags({ dirty });
  }

  function clusterHasDirty(win: Window): boolean {
    return clusterMembers(win).some(
      (member) => semanticWindowHandle(member)?.flag("dirty") ?? isWindowDocumentEdited(member),
    );
  }

  function confirmDiscardChanges(win: Window): Promise<boolean> {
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

  function hideWindowGroup(value: WindowIdentity, opts: { skipDirtyCheck?: boolean } = {}): void {
    const win = semantic(value);
    const semanticWindow = win;
    const registration = windowSystem.registration(semanticWindow);
    if (!registration) return;
    if (animating(win)) return;
    if (!opts.skipDirtyCheck && clusterHasDirty(win)) {
      void confirmDiscardChanges(win).then((ok) => {
        if (ok) hideWindowGroup(win, { skipDirtyCheck: true });
      });
      return;
    }
    if (!registration.current()) return;
    windowSystem.hide(semanticWindow);
  }

  function realizeDetachedClose(
    operation: DesktopWindowCloseOperation,
    opts: { origin?: WindowEffectRect | null },
  ): void {
    const semanticMembers = [...operation.windows];
    if (!semanticMembers.length || !operation.current()) return;
    const members = semanticMembers.map((appWindow) => ({
      appWindow,
      frame: semanticWindowHandle(appWindow),
    }));
    const leadRegistration = windowSystem.registration(semanticMembers[0]);
    if (!leadRegistration?.current()) return;
    const host = effects();
    if (host.hostsEnabled() && !isMobile())
      host.dissolve(closeEffect(), effectMembers(semanticMembers), opts.origin);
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
        if (member.frame) stops.push(member.frame.onDisconnect(settleAfterEveryMount));
        const registration = windowSystem.registration(semantic);
        if (registration) stops.push(registration.onTerminal(settleAfterEveryMount));
      }
      for (const member of members) {
        if (!operation.current()) {
          stopWatching();
          return;
        }
        if (member.frame) member.frame.remove();
        else member.appWindow.dispose();
        settleAfterEveryMount();
      }
      settleAfterEveryMount();
    });
  }

  function destroyWindowGroup(
    value: WindowIdentity,
    opts: { origin?: WindowEffectRect | null } = {},
  ): void {
    const win = semantic(value);
    const semanticWindow = win;
    if (animating(win)) return;
    const frame = semanticWindowHandle(win);
    frame?.takeModalTeardown()?.();
    frame?.takeSheetTeardown()?.();
    const operation = windowSystem.prepareDetach(semanticWindow);
    if (operation) realizeDetachedClose(operation, opts);
  }

  /**
   * Close a window through its close policy. `origin` is the control that asked
   * for the close (viewport px) — the close effect starts from it.
   */
  function closeWindow(
    value: WindowIdentity,
    opts: { origin?: WindowEffectRect | null } = {},
  ): Promise<boolean> {
    const win = semantic(value);
    if (animating(win)) return Promise.resolve(false);
    const finish = async () => {
      // Special browser-only surfaces still own a native dismissal action.
      // Normal application windows store this policy on their semantic Window.
      const frame = semanticWindowHandle(win);
      const action = frame?.closeAction();
      if (typeof action === "function") {
        const authorization = await windowSystem.authorizeClose(win);
        if (!authorization?.current()) return false;
        await action(frame!);
        return true;
      }
      const decision = await windowSystem.prepareClose(win);
      if (!decision) return false;
      if (decision.kind === "detach") realizeDetachedClose(decision.operation, opts);
      return true;
    };
    // A semantic prompt supersedes the generic native dirty prompt, matching
    // the existing policy order. DesktopWindowSystem executes that prompt and
    // owns its exact-registration cancellation.
    if (!getWindowClosePrompt(win) && clusterHasDirty(win)) {
      return confirmDiscardChanges(win).then((ok) => (ok ? finish() : false));
    }
    return finish();
  }

  function hideSingleWindow(value: WindowIdentity): void {
    const win = semantic(value);
    if (!windowSystem.hideMember(win, FADE_MS)) return;
    semanticWindowHandle(win)?.setFlags({ userClosed: true });
    const group = win.group();
    if (group) saveClusterOpenState(group);
  }

  function showSingleWindow(value: WindowIdentity): void {
    const win = semantic(value);
    if (!windowSystem.showMember(win)) return;
    semanticWindowHandle(win)?.setFlags({ userClosed: false });
    playRevealEffect([win]);
    const group = win.group();
    if (group) {
      saveClusterOpenState(group);
      if (semanticWindowHandle(win)?.flag("detached"))
        import("./cluster.ts").then((module) => {
          if (windowSystem.registration(win)?.current() && win.group() === group)
            module.reflowCluster(group);
        });
    }
  }

  function minimizeWindow(value: WindowIdentity): void {
    const win = semantic(value);
    if (animating(win)) return;
    {
      const host = effects();
      const frame = semanticWindowHandle(win);
      const target = frame ? host.minimizeTarget(frame) : null;
      if (!target) {
        busEmit(TOPIC_BEFORE_MINIMIZE, win);
        finishPlainMinimize(win);
        return;
      }
      busEmit(TOPIC_BEFORE_MINIMIZE, win);
      const members = clusterMembers(win).filter((member) => !isWindowUserClosed(member));
      if (!members.length) {
        finishTarget(host, win);
        windowSystem.focusPrevious();
        return;
      }
      const expected = new Map(members.map((member) => [member, member.captureFrameTransition()]));
      const done = () => {
        for (const member of members) {
          if (!expected.get(member)?.current()) continue;
          const transition = member.applyFrameState({ minimized: true, active: false });
          if (!transition.current()) continue;
          windowSystem.removeFromActiveStack(member);
          if (!transition.current()) continue;
          windowSystem.notifyDeactivated(member);
        }
        finishTarget(host, win);
        windowSystem.focusPrevious();
      };
      if (host.hostsEnabled() && fxEnabled("genie")) {
        setAnimating(win, true);
        void host.genieMinimize(frame!, target, effectMembers(members), done).then((ok) => {
          if (!ok) host.flip(effectMembers(members), target, "minimize", done);
          setAnimating(win, false);
        });
      } else host.flip(effectMembers(members), target, "minimize", done);
    }
  }

  /** Minimize every currently visible desktop window for the Show Desktop verb. */
  function minimizeAllWindows(): void {
    for (const win of windowSystem.windows().filter((win) => win.lifecycle === "mounted")) {
      if (!win.frameState().minimized) minimizeWindow(win);
    }
  }

  function restoreWindow(value: string | WindowIdentity): void {
    const win =
      typeof value === "string"
        ? windowSystem
            .windows()
            .filter((win) => win.lifecycle === "mounted")
            .find((candidate) => semanticWindowHandle(candidate)?.minId() === value)
        : semantic(value);
    if (!win || animating(win)) return;
    busEmit(TOPIC_WINDOW_RESTORED, win);
    {
      const host = effects();
      const members = clusterMembers(win).filter((member) => !isWindowUserClosed(member));
      for (const member of members) setAnimating(member, true);
      bringToFront(win, windowSystem);
      const expected = new Map(
        members.map((member) => [
          member,
          member.applyFrameState({ closed: false, minimized: false }),
        ]),
      );
      const frame = semanticWindowHandle(win);
      const target = frame ? host.minimizeTarget(frame) : null;
      if (!target) {
        for (const member of members) {
          if (!expected.get(member)?.current()) continue;
          setAnimating(member, false);
          if (expected.get(member)?.current()) member.applyFrameState({ visible: true });
        }
        finishTarget(host, win);
        return;
      }
      const done = () => {
        for (const member of members) {
          if (!expected.get(member)?.current()) continue;
          setAnimating(member, false);
          if (expected.get(member)?.current()) member.applyFrameState({ visible: true });
        }
        finishTarget(host, win);
      };
      if (host.hostsEnabled() && fxEnabled("genie")) {
        void host.genieRestore(frame!, target, effectMembers(members), done).then((ok) => {
          if (!ok) host.flip(effectMembers(members), target, "restore", done);
        });
      } else host.flip(effectMembers(members), target, "restore", done);
    }
  }

  function toggleMaximize(value: WindowIdentity): void {
    const win = semantic(value);
    if (animating(win) || !win.canMaximize()) return;
    if (win.frameState().maximized) unmaximizeWindow(win);
    else maximizeWindow(win);
  }

  function maximizeWindow(value: WindowIdentity): void {
    const win = semantic(value);
    if (win.frameState().maximized || !win.canMaximize()) return;
    if (snapRegion(win) === null) {
      const { left, top, width, height } = win.authoredGeometry();
      animationState(win).preMaxRect = { left, top, width, height };
    }
    win.applyFrameState({ maximized: true });
    setSnapRegion(win, null);
    const wa = workingArea();
    const apply = () => {
      win.setGeometry({ left: wa.left, top: wa.top, width: wa.width, height: wa.height });
      if (!isMobile()) semanticWindowHandle(win)?.applyHeight(wa.height);
    };
    {
      const host = effects();
      const frame = semanticWindowHandle(win);
      if (!isMobile() && frame)
        void host.morphResize(frame, apply).then(() => bringToFront(win, windowSystem));
      else {
        apply();
        bringToFront(win, windowSystem);
      }
    }
  }

  function unmaximizeWindow(value: WindowIdentity): void {
    const win = semantic(value);
    if (!win.frameState().maximized) return;
    const apply = () => {
      restoreWindowRect(win);
      win.applyFrameState({ maximized: false });
    };
    {
      const host = effects();
      const frame = semanticWindowHandle(win);
      if (!isMobile() && frame) void host.morphResize(frame, apply);
      else apply();
    }
  }

  function snapWindow(value: WindowIdentity, region: string): void {
    const win = semantic(value);
    if (animating(win) || !win.canMaximize()) return;
    const rect = snapRectFor(region, workingArea());
    if (!rect) return;
    if (snapRegion(win) !== null && snapRegion(win) === region) {
      restoreWindowRect(win);
      setSnapRegion(win, null);
      return;
    }
    if (snapRegion(win) === null && !win.frameState().maximized) {
      const { left, top, width, height } = win.authoredGeometry();
      animationState(win).preMaxRect = { left, top, width, height };
    }
    win.applyFrameState({ maximized: false });
    setSnapRegion(win, region);
    win.setGeometry({ left: rect.left, top: rect.top, width: rect.width, height: rect.height });
    if (!isMobile()) semanticWindowHandle(win)?.applyHeight(rect.height);
    bringToFront(win, windowSystem);
  }

  function restoreWindowRect(win: Window): void {
    const rect = animationState(win).preMaxRect ?? {
      left: null,
      top: null,
      width: null,
      height: null,
    };
    const semanticWindow = win;
    semanticWindow.setGeometry(rect);
    animationState(win).preMaxRect = null;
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
    {
      separator: false,
      region: "bottom-right",
      label: "Bottom Right",
      icon: "px-snap-bottom-right",
    },
  ];

  function openWindowSnapMenu(win: Window, anchor: WindowEffectRect): void {
    if (!win.canMaximize()) return;
    const maximized = win.frameState().maximized;
    const region = snapRegion(win);
    void Promise.all([import("../../../gui/menu.ts"), import("../../../gui/toolkit.ts")]).then(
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

  function bindWindowFrameActions(windowView: Window): () => void {
    return windowView.onFrameEvent((event) => {
      if (event.type !== "intent") return;
      switch (event.intent.type) {
        case "activate":
          bringToFront(windowView, windowSystem);
          break;
        case "collapse":
          windowView.toggleCollapse();
          break;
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
          openWindowSnapMenu(windowView, event.intent.anchor);
          break;
      }
    });
  }

  return {
    showWindowGroup,
    playRevealEffect,
    requestAttention,
    setWindowDirty,
    hideWindowGroup,
    destroyWindowGroup,
    closeWindow,
    hideSingleWindow,
    showSingleWindow,
    minimizeWindow,
    minimizeAllWindows,
    restoreWindow,
    toggleMaximize,
    maximizeWindow,
    unmaximizeWindow,
    snapWindow,
    bindWindowFrameActions,
  };
}
export type WindowActions = ReturnType<typeof createWindowActions>;
