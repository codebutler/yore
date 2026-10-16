import { hasWindowPresentation } from "./window-presentation-state.ts";
import { desktopEnvironment } from "../../environment/internal/ui-environment.ts";
// Window lifecycle policy. Native frame realization and animation live below
// this module; this file decides which semantic operation applies to a Window.

import { bringToFront, snapRectFor, workingArea } from "./index.ts";
import { isClusterDetached, saveClusterOpenState } from "./cluster.ts";
import { confirmDialog } from "../../dialog.ts";
import { isMobile } from "../../environment/internal/mobile.ts";
import { emit as busEmit } from "../../bus.ts";
import { closeEffect, openEffect, fxEnabled } from "../../appearance/internal/window-effects.ts";
import { readLocalStorage } from "../../../platform/storage.ts";
import { prefersReducedMotion } from "../../../platform/preferences.ts";
import type { WidgetId } from "../../../gui/widget-kernel.ts";
import { clearWindowAnimationState, windowAnimationState } from "./window-state.ts";
import {
  getWindowClosePrompt,
  isWindowUserClosed,
  setWindowDocumentEdited,
} from "./window-policy-state.ts";
import type { DesktopWindowCloseOperation, DesktopWindowSystem } from "./desktop-window-system.ts";
import { windowEffects } from "../../../platform/renderer/window-effects.ts";
import { minimizeAnchorRect } from "./minimize-anchors.ts";
import type {
  WindowEffectsHost,
  WindowEffectRect,
} from "../../../platform/renderer/window-effects.ts";
import type { Window } from "../../../gui/toolkit.ts";
import { windowSystem as frameSystem } from "../../../gui/internal/widgets/window.ts";
import { windowFrameNode } from "../../../gui/internal/window-frame/frame-node.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { panelBuildFor } from "../../../gui/internal/panel-build.ts";
import {
  TOPIC_BEFORE_MINIMIZE,
  TOPIC_WINDOW_RESTORED,
  TOPIC_WINDOW_REVEALED,
} from "./window-system-events.ts";
const FADE_MS = 150;
/** A closing window's fade-out (half of SHOW_HIDE_MS — see the compositor's
 *  WINDOW_FADE_OUT_MS and the frame CSS); the frame is removed when it ends. */
const CLOSE_MS = 250;

/** What `playRevealEffect` is told about the windows it reveals. */
export interface RevealOptions {
  /** The subset arriving fresh (first show, or a reopen after close) rather
   *  than re-shown; only these get the panel build. */
  readonly arrivals?: readonly Window[];
}

/** Windows that have been on screen at least once (a mount that starts
 *  minimized has not). Module-level because `sdk/system/windows.ts` builds a
 *  fresh actions object per call. */
const everShown = new WeakSet<Window>();

export function createWindowActions(windowSystem: DesktopWindowSystem) {
  function clusterMembers(win: Window): readonly Window[] {
    return windowSystem.members(win);
  }

  function animationState(win: Window) {
    return windowAnimationState(win);
  }

  function animating(win: Window): boolean {
    return animationState(win).animating;
  }

  function setAnimating(win: Window, value: boolean): void {
    animationState(win).animating = value;
  }

  function snapRegion(win: Window): string | null {
    return animationState(win).snapRegion;
  }

  function setSnapRegion(win: Window, region: string | null): void {
    animationState(win).snapRegion = region;
  }

  /** The stable id a window was mounted with (`minId`), so a caller that
   *  never held the Window can restore it. */
  function minimizeId(win: Window): string | null {
    return widgetKernel(windowFrameNode(win)).state.content.windowFrame?.minId ?? null;
  }

  function effectMembers(windows: readonly Window[]): WidgetId[] {
    return windows.map((win) => frameSystem(win).frameId());
  }

  function effects(): WindowEffectsHost {
    return windowEffects();
  }

  function revealDbg(...args: unknown[]): void {
    if (readLocalStorage("yore.fx.revealDebug") === "1") console.log("[fx-reveal]", ...args);
  }

  function finishPlainMinimize(win: Window): void {
    const members = clusterMembers(win);
    windowSystem.minimize(win);
    for (const member of members) {
      if (!isWindowUserClosed(member) && frameSystem(member).frameState().minimized)
        windowSystem.notifyDeactivated(member);
    }
  }

  function showWindowGroup(value: Window, { bringToFront: shouldBringToFront = true } = {}): void {
    const lead = value;
    // Read before the show writes the members' frame state.
    const arrivals = clusterMembers(lead).filter(
      (member) => !isWindowUserClosed(member) && isArrival(member),
    );
    const shown = windowSystem.show(lead, { bringToFront: shouldBringToFront });
    playRevealEffect(shown, { arrivals });
    const group = frameSystem(lead).group();
    if (group) import("./cluster.ts").then((module) => module.reflowCluster(group));
  }

  /**
   * Whether showing `win` now is an ARRIVAL — its first time on screen, or a
   * reopen after it was closed (a tray app's window) — rather than a re-show
   * of a window that was minimized or is already up. Read before the show
   * writes its frame state.
   */
  function isArrival(win: Window): boolean {
    const seen = everShown.has(win);
    const { closed } = frameSystem(win).frameState();
    revealDbg("arrival?", frameSystem(win).frameId(), { seen, closed });
    return !seen || closed;
  }

  /**
   * The arrival animation — the close fade's tilt in reverse, or the
   * selected interlaced bands — for windows that just became
   * visible (a fresh mount, or a re-show). Under hosts the effects host plays
   * it from a snapshot; elsewhere the frame's own `.fade-in` transition
   * already draws the plain arrival.
   *
   * `arrivals` (a subset of `values`) are the windows arriving fresh rather
   * than re-shown. With the interlaced look their controls flicker on one by
   * one after the frame lands — with or without hosts, on every renderer. A re-show replays the frame's arrival but not
   * the panel build, and reduced motion skips it.
   * Sheets and genie restores own their own arrival and must not call this.
   */
  function playRevealEffect(
    values: readonly Window[],
    { arrivals = [] }: RevealOptions = {},
  ): void {
    for (const win of values) if (!frameSystem(win).frameState().minimized) everShown.add(win);
    if (values.length) busEmit(TOPIC_WINDOW_REVEALED, values);
    if (!values.length || isMobile()) {
      if (values.length) revealDbg("policy-skip", { mobile: isMobile() });
      return;
    }
    const host = effects();
    const style = openEffect();
    const staggered =
      style === "interlace" && !prefersReducedMotion()
        ? values.filter((win) => arrivals.includes(win))
        : [];
    const plain = values.filter((win) => !staggered.includes(win));
    if (!host.hostsEnabled() && !staggered.length) {
      revealDbg("policy-skip", { reason: "hosts-off", n: values.length });
      return;
    }
    revealDbg("policy-play", { n: values.length, staggered: staggered.length });
    if (plain.length && host.hostsEnabled()) void host.reveal(effectMembers(plain), style);
    if (staggered.length) {
      // Which controls build in, and in what order, is decided here from the
      // retained tree (panel-build.ts); the renderer only realizes it.
      const builds = new Map(staggered.map((win) => [frameSystem(win).frameId(), win]));
      void host.reveal(effectMembers(staggered), style, {
        panelBuild: (member) => {
          const win = builds.get(member);
          return win ? panelBuildFor(win) : null;
        },
      });
    }
  }

  function requestAttention(value: Window): void {
    const win = value;
    if (frameSystem(win).frameState().active && !frameSystem(win).frameState().minimized) return;
    frameSystem(win).applyFrameState({ attention: true });
  }

  function setWindowDirty(value: Window, dirty = true): void {
    const win = value;
    setWindowDocumentEdited(win, dirty);
    frameSystem(win).applyFrameState({ unsaved: dirty });
  }

  function clusterHasDirty(win: Window): boolean {
    return clusterMembers(win).some((member) => frameSystem(member).frameState().unsaved);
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

  function hideWindowGroup(value: Window, opts: { skipDirtyCheck?: boolean } = {}): void {
    const win = value;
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
    // Hosted frames do not paint the CSS visibility transition; animate a
    // captured frame before the retained hide removes it from the composite.
    if (!frameSystem(win).frameState().closed && effects().hostsEnabled() && !isMobile())
      effects().dissolve(closeEffect(), effectMembers(clusterMembers(win)));
    windowSystem.hide(semanticWindow);
  }

  function realizeDetachedClose(
    operation: DesktopWindowCloseOperation,
    opts: { origin?: WindowEffectRect | null },
  ): void {
    const semanticMembers = [...operation.windows];
    if (!semanticMembers.length || !operation.current()) return;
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
      for (const member of semanticMembers) {
        const registration = windowSystem.registration(member);
        if (registration) stops.push(registration.onTerminal(settleAfterEveryMount));
      }
      for (const member of semanticMembers) {
        if (!operation.current()) {
          stopWatching();
          return;
        }
        // Disposal is the close on every renderer: the registration ends with
        // the Window, and the renderer takes the frame off the desktop.
        member.dispose();
        settleAfterEveryMount();
      }
      settleAfterEveryMount();
    });
  }

  function destroyWindowGroup(
    value: Window,
    opts: { origin?: WindowEffectRect | null } = {},
  ): void {
    const win = value;
    const semanticWindow = win;
    if (animating(win)) return;
    // Forced removal cancels the exact peer immediately. Normal dialog answers
    // use closeWindowPresentation and await the host's dismissal effect.
    if (hasWindowPresentation(win)) {
      win.dispose();
      return;
    }
    const operation = windowSystem.prepareDetach(semanticWindow);
    if (operation) realizeDetachedClose(operation, opts);
  }

  /**
   * Close a window through its close policy. `origin` is the control that asked
   * for the close (viewport px) — the close effect starts from it.
   */
  function closeWindow(
    value: Window,
    opts: { origin?: WindowEffectRect | null } = {},
  ): Promise<boolean> {
    const win = value;
    if (animating(win)) return Promise.resolve(false);
    const finish = async () => {
      const host = effects();
      const release =
        host.hostsEnabled() && !isMobile()
          ? await host.prepareCloseCapture?.(effectMembers(clusterMembers(win)))
          : undefined;
      // Close actions (an app's onClose, a dialog's cancel, a guest's own
      // close) are semantic policy: prepareClose runs the one stored on the
      // Window, so every renderer honors them.
      try {
        const decision = await windowSystem.prepareClose(win);
        if (!decision) return false;
        if (decision.kind === "detach") realizeDetachedClose(decision.operation, opts);
        return true;
      } finally {
        release?.();
      }
    };
    // A semantic prompt supersedes the generic native dirty prompt, matching
    // the existing policy order. DesktopWindowSystem executes that prompt and
    // owns its exact-registration cancellation.
    if (!getWindowClosePrompt(win) && clusterHasDirty(win)) {
      return confirmDiscardChanges(win).then((ok) => (ok ? finish() : false));
    }
    return finish();
  }

  function hideSingleWindow(value: Window): void {
    const win = value;
    if (!windowSystem.hideMember(win, FADE_MS)) return;
    const group = frameSystem(win).group();
    if (group) saveClusterOpenState(group);
  }

  function showSingleWindow(value: Window): void {
    const win = value;
    const arrival = isArrival(win);
    if (!windowSystem.showMember(win)) return;
    playRevealEffect([win], { arrivals: arrival ? [win] : [] });
    const group = frameSystem(win).group();
    if (group) {
      saveClusterOpenState(group);
      if (isClusterDetached(win))
        import("./cluster.ts").then((module) => {
          if (windowSystem.registration(win)?.current() && frameSystem(win).group() === group)
            module.reflowCluster(group);
        });
    }
  }

  function minimizeWindow(value: Window): void {
    const win = value;
    if (animating(win)) return;
    {
      const host = effects();
      const target = minimizeAnchorRect(win);
      if (!target) {
        busEmit(TOPIC_BEFORE_MINIMIZE, win);
        finishPlainMinimize(win);
        return;
      }
      busEmit(TOPIC_BEFORE_MINIMIZE, win);
      const members = clusterMembers(win).filter((member) => !isWindowUserClosed(member));
      if (!members.length) {
        windowSystem.focusPrevious();
        return;
      }
      for (const member of members) setAnimating(member, true);
      const expected = new Map(
        members.map((member) => [member, frameSystem(member).captureFrameTransition()]),
      );
      const done = () => {
        for (const member of members) {
          setAnimating(member, false);
          if (!expected.get(member)?.current()) continue;
          const transition = frameSystem(member).applyFrameState({
            minimized: true,
            active: false,
          });
          if (!transition.current()) continue;
          windowSystem.removeFromActiveStack(member);
          if (!transition.current()) continue;
          windowSystem.notifyDeactivated(member);
        }
        windowSystem.focusPrevious();
      };
      if (host.hostsEnabled() && fxEnabled("genie")) {
        setAnimating(win, true);
        void host
          .genieMinimize(frameSystem(win).frameId(), target, effectMembers(members), done)
          .then((ok) => {
            // A refused genie falls back to the flip, which stays animating
            // until its own completion clears every member.
            if (!ok && expected.get(win)?.current() && host === effects())
              host.flip(effectMembers(members), target, "minimize", done);
            else setAnimating(win, false);
          });
      } else host.flip(effectMembers(members), target, "minimize", done);
    }
  }

  /** Minimize every currently visible desktop window for the Show Desktop verb. */
  function minimizeAllWindows(): void {
    for (const win of windowSystem.windows().filter((win) => win.lifecycle === "mounted")) {
      if (!frameSystem(win).frameState().minimized) minimizeWindow(win);
    }
  }

  function restoreWindow(value: string | Window): void {
    const win =
      typeof value === "string"
        ? windowSystem
            .windows()
            .filter((win) => win.lifecycle === "mounted")
            .find((candidate) => minimizeId(candidate) === value)
        : value;
    if (!win || animating(win)) return;
    busEmit(TOPIC_WINDOW_RESTORED, win);
    {
      const host = effects();
      const members = clusterMembers(win).filter((member) => !isWindowUserClosed(member));
      // A restore is on screen from here on — a later show is not an arrival.
      for (const member of members) everShown.add(member);
      for (const member of members) setAnimating(member, true);
      bringToFront(win, windowSystem);
      const expected = new Map(
        members.map((member) => [
          member,
          frameSystem(member).applyFrameState({ closed: false, minimized: false }),
        ]),
      );
      const target = minimizeAnchorRect(win);
      if (!target) {
        for (const member of members) {
          if (!expected.get(member)?.current()) continue;
          setAnimating(member, false);
          if (expected.get(member)?.current())
            frameSystem(member).applyFrameState({ visible: true });
        }
        return;
      }
      const done = () => {
        for (const member of members) {
          if (!expected.get(member)?.current()) continue;
          setAnimating(member, false);
          if (expected.get(member)?.current())
            frameSystem(member).applyFrameState({ visible: true });
        }
      };
      if (host.hostsEnabled() && fxEnabled("genie")) {
        void host
          .genieRestore(frameSystem(win).frameId(), target, effectMembers(members), done)
          .then((ok) => {
            if (!ok && expected.get(win)?.current() && host === effects())
              host.flip(effectMembers(members), target, "restore", done);
          });
      } else host.flip(effectMembers(members), target, "restore", done);
    }
  }

  function toggleMaximize(value: Window): void {
    const win = value;
    if (animating(win) || !win.canMaximize()) return;
    if (frameSystem(win).frameState().maximized) unmaximizeWindow(win);
    else maximizeWindow(win);
  }

  function morphGeometry(win: Window, apply: () => void, front = false): void {
    const registration = windowSystem.registration(win);
    if (!registration?.current()) return;
    const current = () => registration.current() && win.lifecycle === "mounted";
    if (isMobile()) {
      apply();
      if (front && current()) bringToFront(win, windowSystem);
      return;
    }
    setAnimating(win, true);
    void effects()
      .morphResize(frameSystem(win).frameId(), () => {
        if (current()) apply();
      })
      .then(
        () => {
          if (!current()) return;
          setAnimating(win, false);
          if (front) bringToFront(win, windowSystem);
        },
        (error) => {
          if (current()) setAnimating(win, false);
          console.error("Window geometry animation failed", error);
        },
      );
  }

  function maximizeWindow(value: Window, forceMobile = false): void {
    const win = value;
    if (frameSystem(win).frameState().maximized || (!forceMobile && !win.canMaximize())) return;
    if (snapRegion(win) === null) {
      const { left, top, width, height } = frameSystem(win).authoredGeometry();
      animationState(win).preMaxRect = { left, top, width, height };
    }
    frameSystem(win).applyFrameState({ maximized: true });
    setSnapRegion(win, null);
    const wa = workingArea();
    const apply = () => {
      win.setGeometry({ left: wa.left, top: wa.top, width: wa.width, height: wa.height });
    };
    morphGeometry(win, apply, true);
  }

  function unmaximizeWindow(value: Window): void {
    const win = value;
    if (!frameSystem(win).frameState().maximized) return;
    const apply = () => {
      restoreWindowRect(win);
      frameSystem(win).applyFrameState({ maximized: false });
    };
    morphGeometry(win, apply);
  }

  function snapWindow(value: Window, region: string): void {
    const win = value;
    if (animating(win) || !win.canMaximize()) return;
    const rect = snapRectFor(region, workingArea());
    if (!rect) return;
    if (snapRegion(win) !== null && snapRegion(win) === region) {
      morphGeometry(win, () => {
        restoreWindowRect(win);
        setSnapRegion(win, null);
      });
      return;
    }
    if (snapRegion(win) === null && !frameSystem(win).frameState().maximized) {
      const { left, top, width, height } = frameSystem(win).authoredGeometry();
      animationState(win).preMaxRect = { left, top, width, height };
    }
    frameSystem(win).applyFrameState({ maximized: false });
    setSnapRegion(win, region);
    morphGeometry(
      win,
      () => {
        win.setGeometry({ left: rect.left, top: rect.top, width: rect.width, height: rect.height });
      },
      true,
    );
  }

  function restoreWindowRect(win: Window): void {
    const rect = animationState(win).preMaxRect ?? {
      left: null,
      top: null,
      width: null,
      height: null,
    };
    // The rect may hold percentages of the desktop: the frame-length route.
    frameSystem(win).setFrameGeometry(rect);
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
    const maximized = frameSystem(win).frameState().maximized;
    const region = snapRegion(win);
    void Promise.all([import("../../../gui/menu.ts"), import("../../../gui/toolkit.ts")]).then(
      ([{ openMenu }, { Menu }]) => {
        const menu = new Menu().add(
          new Menu(maximized ? "Restore" : "Maximize")
            .icon("expand")
            .checked(maximized)
            .onClick(() => void toggleMaximize(win)),
        );
        menu.add(new Menu().separator());
        for (const item of SNAP_MENU)
          menu.add(
            "region" in item
              ? new Menu(item.label)
                  .icon(item.icon)
                  .checked(region === item.region)
                  .onClick(() => void snapWindow(win, item.region))
              : new Menu().separator(),
          );
        openMenu({ menu, x: anchor.left, y: anchor.top + anchor.height + 2 }, desktopEnvironment());
      },
    );
  }

  /** Rolls a window up to its titlebar (or, with `collapsed` false, down
   *  again), as its titlebar's collapse does; nothing when it already is. */
  function setWindowCollapsed(win: Window, collapsed: boolean): void {
    if (frameSystem(win).frameState().collapsed !== collapsed) frameSystem(win).toggleCollapse();
  }

  function bindWindowFrameActions(windowView: Window): () => void {
    return frameSystem(windowView).onFrameEvent((event) => {
      if (event.type !== "intent") return;
      switch (event.intent.type) {
        case "activate":
          bringToFront(windowView, windowSystem);
          break;
        case "collapse":
          frameSystem(windowView).toggleCollapse();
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
    setWindowCollapsed,
    toggleMaximize,
    maximizeWindow,
    unmaximizeWindow,
    snapWindow,
    bindWindowFrameActions,
  };
}
export type WindowActions = ReturnType<typeof createWindowActions>;
