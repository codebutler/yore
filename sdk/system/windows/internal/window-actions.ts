import { environmentOf } from "../../../gui/environment.ts";
import { hasWindowPresentation } from "./window-presentation-state.ts";
import { noteWindowDeparture, noteWindowLeaving } from "./window-departures.ts";
import { desktopEnvironment } from "../../environment/internal/ui-environment.ts";
// Window lifecycle policy. Native frame realization and animation live below
// this module; this file decides which semantic operation applies to a Window.

import { bringToFront, maximizedRect, rememberedPlace, snapRectFor, workingArea } from "./index.ts";
import { isClusterDetached, saveClusterOpenState } from "./cluster.ts";
import { confirmDialog } from "../../dialog.ts";
import { isMobile } from "../../environment/internal/mobile.ts";
import { emit as busEmit } from "../../bus.ts";
import { closeEffect, openEffect, fxEnabled } from "../../appearance/internal/window-effects.ts";
import { readLocalStorage } from "../../../platform/storage.ts";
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
import type { Menu, Window } from "../../../gui/toolkit.ts";
import {
  addAboutCommand,
  addToolbarCommands,
  addWindowCommands,
  windowFrameMenu,
  windowSnapMenu,
  windowToolbarMenu,
} from "./window-commands.ts";
import { desktopList, moveWindowToDesktop, windowDesktop } from "../../desktops.ts";
import { windowSystem as frameSystem } from "../../../gui/internal/widgets/window.ts";
import { windowFrameNode } from "../../../gui/internal/window-frame/frame-node.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { addEditCommands } from "../../../gui/internal/edit-commands.ts";
import { goesWith, ownersOf } from "./owned-windows.ts";
import { addHistoryCommand } from "./history-command.ts";
import { bindProgramHistory } from "./program-history.ts";
import {
  TOPIC_BEFORE_MINIMIZE,
  TOPIC_WINDOW_RESTORED,
  TOPIC_WINDOW_REVEALED,
} from "./window-system-events.ts";
import { WINDOW_PRESENCE } from "../../../platform/renderer/window-presence.ts";
/** A hidden or closing window's fade-out (window-presence.ts): the frame is
 *  set aside, or removed, when it ends. */
const FADE_MS = WINDOW_PRESENCE.leaveMs;
const CLOSE_MS = WINDOW_PRESENCE.leaveMs;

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
    const shown = windowSystem.show(lead, { bringToFront: shouldBringToFront });
    playRevealEffect(shown);
    const group = frameSystem(lead).group();
    if (group) {
      const retirement = environmentOf(lead).retirement;
      retirement.own(
        import("./cluster.ts").then((module) => {
          module.reflowCluster(group);
        }),
      );
    }
  }

  /**
   * The arrival animation — the close fade's tilt in reverse, or the
   * selected interlaced bands — for windows that just became
   * visible (a fresh mount, or a re-show). Under hosts the effects host plays
   * it from a snapshot; elsewhere the frame's own `.fade-in` transition
   * already draws the plain arrival, so this is a no-op.
   * Sheets and genie restores own their own arrival and must not call this.
   */
  function playRevealEffect(values: readonly Window[]): void {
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
    // A window mounted minimized (a document window that shows itself once
    // its file has loaded) arrives later, through its restore; animating it
    // now would play the arrival twice. Shared policy, so every renderer
    // agrees: Skia's host plays whatever trees it is given.
    const arriving = values.filter((win) => !frameSystem(win).frameState().minimized);
    if (!arriving.length) {
      revealDbg("policy-skip", { reason: "minimized", n: values.length });
      return;
    }
    revealDbg("policy-play", { n: arriving.length });
    void host.reveal(effectMembers(arriving), openEffect());
  }

  function requestAttention(value: Window): void {
    const win = value;
    if (frameSystem(win).frameState().active && !frameSystem(win).frameState().minimized) return;
    frameSystem(win).applyFrameState({ attention: true });
  }

  function setWindowDirty(value: Window, dirty = true): void {
    const win = value;
    // A window leaving its desktop keeps the mark it left with: a frame
    // state written now supersedes the close's own transition, and the
    // close then never disposes it. A made app's draft goes to the Trash as
    // its window leaves, and the document chrome's path follower wrote
    // `unsaved: false` here mid-departure, stranding a closed, mounted Notes
    // window.
    if (frameSystem(win).frameState().closed) return;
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
    return confirmDialog(
      `Close without saving? Unsaved changes in “${win.label()}” will be lost.`,
      {
        parent: win,
        title: "Unsaved Changes",
        okLabel: "Close Without Saving",
        cancelLabel: "Cancel",
        defaultButton: "cancel",
      },
    );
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
    const lead = semanticMembers[0];
    if (!lead) return;
    const leadRegistration = windowSystem.registration(lead);
    if (!leadRegistration?.current()) return;
    const host = effects();
    if (host.hostsEnabled() && !isMobile())
      host.dissolve(closeEffect(), effectMembers(semanticMembers), opts.origin);
    // Closed and still fading: it leaves on its own (window-departures.ts).
    let departed!: () => void;
    const gone = new Promise<void>((resolve) => (departed = resolve));
    for (const member of semanticMembers) noteWindowDeparture(member, gone);
    for (const member of semanticMembers) member.own(departed);
    leadRegistration.delay(CLOSE_MS, () => {
      departed();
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
    if (typeof (win as unknown) !== "object" || (win as unknown) === null)
      return Promise.resolve(false);
    if (animating(win)) return Promise.resolve(false);
    const finish = async () => {
      const host = effects();
      const capture =
        host.hostsEnabled() && !isMobile()
          ? host.prepareCloseCapture?.(effectMembers(clusterMembers(win)))
          : undefined;
      if (capture) noteWindowLeaving(win, capture);
      const release = capture ? await capture : undefined;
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
    if (!windowSystem.showMember(win)) return;
    playRevealEffect([win]);
    const group = frameSystem(win).group();
    if (group) {
      saveClusterOpenState(group);
      if (isClusterDetached(win)) {
        const retirement = environmentOf(win).retirement;
        retirement.own(
          import("./cluster.ts").then((module) => {
            if (windowSystem.registration(win)?.current() && frameSystem(win).group() === group)
              module.reflowCluster(group);
          }),
        );
      }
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
      if (!goesWith(win) && !frameSystem(win).frameState().minimized) minimizeWindow(win);
    }
  }

  /** Brings back what `win` goes with, where that is out of sight: it cannot
   *  be shown without. */
  function showOwners(win: Window): void {
    for (const owner of [...ownersOf(win)].reverse()) {
      const { minimized, collapsed } = frameSystem(owner).frameState();
      if (collapsed) setWindowCollapsed(owner, false);
      if (minimized) restoreWindow(owner);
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
    showOwners(win);
    busEmit(TOPIC_WINDOW_RESTORED, win);
    {
      const host = effects();
      const members = clusterMembers(win).filter((member) => !isWindowUserClosed(member));
      for (const member of members) setAnimating(member, true);
      // A closed window is not raised: one hidden and wanted again is open first.
      if (!isWindowUserClosed(win)) frameSystem(win).applyFrameState({ closed: false });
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

  /** The geometry animation each window is in, the last one started. */
  const morphs = new WeakMap<Window, object>();
  function morphGeometry(win: Window, apply: () => void, front = false): void {
    const registration = windowSystem.registration(win);
    if (!registration?.current()) return;
    const current = () => registration.current() && win.lifecycle === "mounted";
    if (isMobile()) {
      apply();
      if (front && current()) bringToFront(win, windowSystem);
      return;
    }
    // One that turns the window back ends the one before it, which is not to
    // say that the window has arrived.
    const own = {};
    morphs.set(win, own);
    const morphing = (on: boolean) => {
      if (morphs.get(win) !== own) return;
      setAnimating(win, on);
      animationState(win).morphing = on;
    };
    morphing(true);
    void effects()
      .morphResize(frameSystem(win).frameId(), () => {
        if (current()) apply();
      })
      .then(
        () => {
          if (!current()) return;
          morphing(false);
          if (front) bringToFront(win, windowSystem);
        },
        (error: unknown) => {
          if (current()) morphing(false);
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
    const rect = maximizedRect(win);
    const apply = () => {
      win.setGeometry(rect);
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
    const rect = snapRectFor(region, workingArea(win.frame()));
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
    frameSystem(win).setFrameGeometry(rememberedPlace(rect));
    animationState(win).preMaxRect = null;
  }

  function openMenuAt(win: Window, menu: Menu | null, x: number, y: number): void {
    if (!menu) return;
    void import("../../../gui/internal/menu-engine.ts").then(({ openMenu }) =>
      openMenu({ items: menu, x, y, opener: win }, desktopEnvironment()),
    );
  }

  /** The Maximize button's right-click: Maximize/Restore and the Tile rows,
   *  built from the window's own Window commands. */
  function openWindowSnapMenu(win: Window, anchor: WindowEffectRect): void {
    if (!win.canMaximize()) return;
    openMenuAt(win, windowSnapMenu(win), anchor.left, anchor.top + anchor.height + 2);
  }

  /**
   * Gives an app window its Window commands, and the titlebar's right-click
   * menu built from them (where no `onContextMenu` handler of the window's
   * own took the click). The disposer takes both away.
   */
  function bindWindowCommands(win: Window): () => void {
    const removeCommands = addWindowCommands(win, {
      minimize: minimizeWindow,
      toggleMaximize,
      toggleCollapse: (target) => void frameSystem(target).toggleCollapse(),
      snap: snapWindow,
      snapRegion,
      close: (target) => void closeWindow(target),
      desktops: desktopList,
      windowDesktop,
      moveToDesktop: moveWindowToDesktop,
    });
    // Undo, Redo, Cut, Copy, Paste and Select All, which act on the focus.
    const removeEditCommands = bindEditCommands(win);
    const removeToolbarCommands = addToolbarCommands(win);
    const removeAboutCommand = addAboutCommand(win);
    const stopMenu = frameSystem(win).onFrameMenu(({ x, y }) => {
      openMenuAt(win, windowFrameMenu(win), x, y);
    });
    const stopToolbarMenu = frameSystem(win).onToolbarMenu(({ x, y }) => {
      openMenuAt(win, windowToolbarMenu(win), x, y);
    });
    return () => {
      stopMenu();
      stopToolbarMenu();
      removeAboutCommand();
      removeToolbarCommands();
      removeEditCommands();
      removeCommands();
    };
  }

  /**
   * The Edit commands — Undo, Redo, Cut, Copy, Paste, Select All, and
   * History for a labeled history — which a sheet or modal a program shows
   * has as well as its app windows (its form's fields and model are edited
   * there too).
   */
  function bindEditCommands(win: Window): () => void {
    const removeEditCommands = addEditCommands(win);
    const removeHistoryCommand = addHistoryCommand(win);
    // A program's own UndoHistory (Window.undoHistory) is the window's history.
    const unbindHistory = bindProgramHistory(win);
    return () => {
      unbindHistory();
      removeHistoryCommand();
      removeEditCommands();
    };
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
    showOwners,
    setWindowCollapsed,
    toggleMaximize,
    maximizeWindow,
    unmaximizeWindow,
    snapWindow,
    bindWindowFrameActions,
    bindWindowCommands,
    bindEditCommands,
  };
}
export type WindowActions = ReturnType<typeof createWindowActions>;
