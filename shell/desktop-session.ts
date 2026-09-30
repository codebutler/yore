import { createWindowActions } from "../sdk/system/windows/internal/window-actions.ts";
import { createDesktopBackground } from "../sdk/system/wallpaper/internal/canvas-grid.ts";
import {
  Box,
  Button,
  Span,
  Surface,
  signal,
  foregroundColor,
  windowColor,
  type Window,
} from "../sdk/gui/toolkit.ts";
import type { UiEnvironment } from "../sdk/platform/ui-environment.ts";
import type { AppRuntime } from "../sdk/system/apps/internal/app-runtime.ts";
import type { AppVfs } from "../sdk/system/files/internal/vfs-instance.ts";
import type { DesktopWindowSystem } from "../sdk/system/windows/internal/desktop-window-system.ts";
import { glyphFromName, resolveEntryGlyph } from "../sdk/system/icons/policy.ts";
import { createStartMenu, type StartMenuDependencies } from "./taskbar/start-menu-instance.ts";
import {
  createTaskButtons,
  type TaskButtonsDependencies,
} from "./taskbar/task-buttons-instance.ts";
import { createTaskbar, type TaskbarDependencies } from "./taskbar/composition.ts";
import {
  createQuickLaunchInstance,
  type QuickLaunchDependencies,
} from "./taskbar/quick-launch-instance.ts";
import { createClock, type ClockDependencies } from "./taskbar/clock-instance.ts";
import { createShowDesktop } from "./taskbar/show-desktop-instance.ts";

import { createTrayInstance, type TrayDependencies } from "./taskbar/tray-instance.ts";
import { installGameActivityObserver } from "../sdk/system/awareness/internal/game-activity.ts";

/** Host services only. Component construction and their mutual dependencies
 * (menu state, pin helpers, Show Desktop) belong to the session. */
export interface DesktopSessionServices {
  startMenu?: Partial<
    Omit<
      StartMenuDependencies,
      "isQlPinned" | "findPinByTarget" | "pinToQuickLaunch" | "unpinFromQuickLaunch"
    >
  >;
  quickLaunch?: Partial<QuickLaunchDependencies>;
  taskButtons?: Partial<
    Omit<
      TaskButtonsDependencies,
      | "isQlPinned"
      | "findPinByTarget"
      | "pinToQuickLaunch"
      | "unpinFromQuickLaunch"
      | "toggleShowDesktop"
    >
  >;
  clock?: Partial<ClockDependencies>;
  tray?: Partial<TrayDependencies>;
  showDesktop?: Parameters<typeof createShowDesktop>[0];
  taskbar?: Partial<
    Omit<
      TaskbarDependencies,
      | "createQuickLaunch"
      | "createTaskButtons"
      | "createTray"
      | "createClock"
      | "createShowDesktop"
      | "closeStartMenu"
      | "initStartMenu"
      | "positionQuickLaunchRoot"
      | "startMenuOpen"
      | "toggleStartMenu"
    >
  >;
}

/** Own the shared shell components beside this desktop's runtime and services. */
export interface DesktopSessionOptions {
  environment: UiEnvironment;
  runtime: AppRuntime;
  windows: DesktopWindowSystem;
  vfs: AppVfs;
  services?: DesktopSessionServices;
}

export function createDesktopSession(options: DesktopSessionOptions) {
  const { environment, runtime, windows, vfs, services = {} } = options;
  let disposed = false;
  const actions = createWindowActions(windows);
  let launchRevision = 0;
  let errorSurface: Surface | null = null;
  const roots: Surface[] = [];
  const frameListeners = new Map<Window, () => void>();
  const windowListeners = new Set<() => void>();
  const taskbarEdge = signal<"bottom" | "top" | "left" | "right">("bottom");
  const desktopEnvironment = () => environment;
  const isMobile = () => false;
  const getEdge = () => taskbarEdge.get();
  const isVertical = (edge: string) => edge === "left" || edge === "right";
  const workingArea = () => {
    const { width, height } = environment.services.geometry.read();
    return { left: 0, top: 0, right: width, bottom: Math.max(0, height - 28) };
  };
  const mediaConditionMatches = () => environment.services.geometry.read().width <= 640;
  const scheduleFrame = (callback: () => void) => environment.services.scheduler.frame(callback);
  const unsupported = (action: string) =>
    showError(action, new Error(`${action} is not available in this desktop session.`));
  const quickLaunch = createQuickLaunchInstance({
    desktopEnvironment,
    vfs,
    appsById: runtime.APPS,
    loadAppModule: runtime.loadAppModule,
    openApp,
    openEntry: (entry) => unsupported(`Open ${entry.path || entry.type || "file"}`),
    glyphForEntry: (entry) => resolveEntryGlyph(entry, runtime.iconForType(entry?.type)),
    glyphForApp: (id) => glyphFromName(runtime.APPS[id]?.icon || ""),
    isMobile,
    isVertical,
    taskbarEdge,
    mediaConditionMatches,
    onMediaConditionChange: (_query, callback) =>
      environment.services.geometry.subscribe(() => callback(mediaConditionMatches())),
    onError: showError,
    ...services.quickLaunch,
  });
  const pins = {
    isQlPinned: quickLaunch.isPinned,
    findPinByTarget: quickLaunch.findPinByTarget,
    pinToQuickLaunch: quickLaunch.pinToQuickLaunch,
    unpinFromQuickLaunch: quickLaunch.unpinFromQuickLaunch,
  };
  let background: ReturnType<typeof createDesktopBackground> | null = null;
  let bar: Surface | null = null;
  let startTrigger: Box | null = null;
  const menu = createStartMenu({
    desktopEnvironment,
    appsById: runtime.APPS,
    vfsList: vfs.list,
    vfsStat: vfs.stat,
    isSharedPath: vfs.isSharedPath,
    appContextItems: (id) => (id ? (runtime.APPS[id]?.contextItems?.() ?? []) : []),
    glyphForEntry: (entry) => resolveEntryGlyph(entry, runtime.iconForType(entry.type)),
    openEntry: (entry) => {
      if ((entry.type === "app" || entry.type === "game") && entry.appId)
        return openApp(entry.appId);
      unsupported(`Open ${entry.path || entry.type || "file"}`);
    },
    lockScreen: () => unsupported("Lock"),
    showLogOffDialog: () => unsupported("Log Off"),
    openRunDialog: () => unsupported("Run"),
    onMetaTap: () => () => {},
    onOpened: () => {},
    isAppInputCaptured: () => false,
    onGlobalKeys: (callback) =>
      environment.services.keyboard.push("start-menu-toggle", callback, { tier: "global" }),
    isMobile,
    getEdge,
    workingArea,
    getIdentity: async () => ({}),
    ...pins,
    mediaConditionMatches,
    prefersReducedMotion: () => environment.services.preferences.read().reducedMotion,
    cyberFx: () => false,
    controlBounds: (id) => {
      if (!bar) return null;
      if (id === "yore-taskbar") return bar.rect();
      return id === "yore-start-button" ? (startTrigger?.rect() ?? null) : null;
    },
    scheduleFrame,
    onStartMenuCloseRequest: () => () => {},
    ...services.startMenu,
  });
  const showDesktop = createShowDesktop({
    workingArea,
    listSemanticWindows: () => [...windows.windows()],
    ...services.showDesktop,
  });
  const tray = createTrayInstance({
    desktopEnvironment,
    isMobile,
    isVertical,
    taskbarEdge,
    ...services.tray,
  });
  function closeError() {
    const previous = errorSurface;
    errorSurface = null;
    previous?.dispose();
  }
  function showError(id: string, error: unknown) {
    if (disposed) return;
    closeError();
    const message = error instanceof Error ? error.message : String(error);

    const { width, height } = environment.services.geometry.read();
    const notice = new Surface({ shadow: false })
      .controlId("desktop-error")
      .absolute()
      .left(8)
      .top(Math.max(0, height - 130))
      .w(Math.max(1, width - 16))
      .h(88)
      .z(1001)
      .bg(windowColor())
      .border(foregroundColor(0.5), 1)
      .uiFont()
      .size(15)
      .flexCol()
      .padX(8)
      .padY(6)
      .gap(4);
    notice.child(new Span().text(`Could not open ${runtime.APPS[id]?.label ?? id}`).nowrap());
    notice.child(new Span().controlId("desktop-error-message").text(message).nowrap().ellipsis());
    notice.child(
      new Button("Dismiss").controlId("desktop-error-dismiss").w(100).onClick(closeError),
    );
    errorSurface = notice;
    try {
      notice.open(environment);
    } catch (failure) {
      errorSurface = null;
      notice.dispose();
      throw failure;
    }
  }
  async function openApp(id: string) {
    const revision = ++launchRevision;
    menu.closeStartMenu();
    closeError();

    try {
      await runtime.openApp(id);
      if (!disposed && revision === launchRevision) {
        refresh();
      }
    } catch (error) {
      if (revision === launchRevision) showError(id, error);
    }
  }

  function refresh() {
    if (disposed) return;
    const live = new Set(windows.windows());
    for (const [win, off] of frameListeners) {
      if (live.has(win)) continue;
      off();
      frameListeners.delete(win);
    }
    for (const win of live) {
      if (frameListeners.has(win)) continue;
      frameListeners.set(
        win,
        win.onFrameEvent(() => {
          if (disposed) return;
          refresh();
        }),
      );
    }
    for (const listener of windowListeners) listener();
  }
  function layout() {
    menu.closeStartMenu();
    closeError();
  }
  let unsubscribe = () => {};
  let stopActivity = () => {};
  function dispose() {
    if (disposed) return;
    disposed = true;
    const failures: unknown[] = [];
    for (const cleanup of [
      ...frameListeners.values(),
      unsubscribe,
      stopActivity,
      () => background?.dispose(),
      menu.dispose,
      quickLaunch.dispose,
      tray.dispose,
      closeError,
      ...roots.reverse().map((root) => () => root.dispose()),
    ]) {
      try {
        cleanup();
      } catch (error) {
        failures.push(error);
      }
    }
    frameListeners.clear();
    windowListeners.clear();
    if (failures.length) throw new AggregateError(failures, "Desktop shell disposal failed");
  }
  try {
    layout();
    background = createDesktopBackground(environment);
    bar = createTaskbar({
      desktopEnvironment,
      isMobile,
      taskbarEdge,
      isVertical,
      hostsEnabled: () => false,
      setHostedTaskbarDock: () => {},
      ...menu,
      initStartMenu: (trigger) => {
        startTrigger = trigger;
        return menu.initStartMenu(trigger);
      },
      createQuickLaunch: quickLaunch.createQuickLaunch,
      createTray: tray.createTray,
      createDesktopPager: null,
      createTaskButtons: () =>
        createTaskButtons({
          desktopEnvironment,
          appsById: runtime.APPS,
          listSemanticWindows: () => [...windows.windows()],
          onWindowsChanged: (callback) => {
            windowListeners.add(callback);
            return () => {
              windowListeners.delete(callback);
            };
          },
          isDesktopSwitching: () => false,
          closeWindow: (win) => {
            void actions.closeWindow(win).catch((error) => showError(win.app() ?? "", error));
          },
          minimizeWindow: actions.minimizeWindow,
          restoreWindow: actions.restoreWindow,
          toggleMaximize: actions.toggleMaximize,
          appPath: runtime.appPath,
          glyphForApp: (id) => glyphFromName(runtime.APPS[id]?.icon || ""),
          isMobile,
          ...pins,
          canPreview: () => false,
          attachPreview: () => {},
          isVertical,
          taskbarEdge,
          toggleShowDesktop: showDesktop.toggle,
          viewport: environment.services.geometry.read,
          onWindowResize: environment.services.geometry.subscribe,
          scheduleFrame,
          ...services.taskButtons,
        }),
      createClock: () =>
        createClock({
          toggleAppVisibility: (id) => {
            void runtime.toggleAppVisibility(id).catch((error) => showError(id, error));
          },
          isMobile,
          isPageHidden: () => false,
          onVisibilityChange: () => () => {},
          mediaConditionMatches,
          onMediaConditionChange: (_query, callback) =>
            environment.services.geometry.subscribe(() => callback(mediaConditionMatches())),
          scheduler: environment.services.scheduler,
          ...services.clock,
        }),
      createShowDesktop: () => showDesktop.button,
      initEdge: () => () => {},
      initTaskbarContextMenu: () => {},
      initVolume: () => () => {},
      edgeForPoint: () => "bottom",
      getEdge,
      applyEdge: null,
      ...services.taskbar,
    });
    roots.push(bar);
    unsubscribe = environment.services.geometry.subscribe(layout);
    stopActivity = installGameActivityObserver({
      appsById: runtime.APPS,
      listSemanticWindows:
        services.taskButtons?.listSemanticWindows ?? (() => [...windows.windows()]),
      onWindowsChanged:
        services.taskButtons?.onWindowsChanged ??
        ((callback) => {
          windowListeners.add(callback);
          return () => {
            windowListeners.delete(callback);
          };
        }),
    });
    refresh();
  } catch (error) {
    try {
      dispose();
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], "Desktop shell setup failed");
    }
    throw error;
  }
  return { refresh, dispose, menu, quickLaunch, finishBootstrap: tray.finishBootstrap };
}
