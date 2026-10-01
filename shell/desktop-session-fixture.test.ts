import type { AppVfs } from "../sdk/system/files/internal/vfs-instance.ts";
import type { DesktopWindowSystem } from "../sdk/system/windows/internal/desktop-window-system.ts";
// Explicit headless service fixture for the component integration tests. Production
// startup supplies the complete services from taskbar/index.ts on both hosts.
import type { WidgetNode } from "../sdk/gui/widget-kernel.ts";
import { signal, type Window, type Surface } from "../sdk/gui/toolkit.ts";
import { createWindowActions } from "../sdk/system/windows/internal/window-actions.ts";
import { glyphFromName, resolveEntryGlyph } from "../sdk/system/icons/policy.ts";
import {
  createDesktopSession,
  type DesktopSessionOptions,
  type DesktopSessionServices,
} from "./desktop-session.ts";

export function desktopSessionFixture(
  options: Omit<DesktopSessionOptions, "services"> & { windows: DesktopWindowSystem; vfs: AppVfs },
) {
  const { environment, runtime, windows, vfs } = options;
  const errors: unknown[] = [];
  let bar: Surface | null = null;
  const listeners = new Set<() => void>();
  const frames = new Map<Window, () => void>();
  const desktopEnvironment = () => environment;
  const taskbarEdge = signal<"bottom" | "top" | "left" | "right">("bottom");
  const isMobile = () => false;
  const isVertical = (edge: string) => edge === "left" || edge === "right";
  const getEdge = () => taskbarEdge.get();
  const workingArea = () => {
    const { width, height } = environment.services.geometry.read();
    return { left: 0, top: 0, right: width, bottom: height - 28 };
  };
  const mediaConditionMatches = () => environment.services.geometry.read().width <= 640;
  const scheduleFrame = (callback: () => void) => environment.services.scheduler.frame(callback);
  const onMediaConditionChange = (_query: string, callback: (matches: boolean) => void) =>
    environment.services.geometry.subscribe(() => callback(mediaConditionMatches()));
  const onError = (_id: string, error: unknown) => {
    errors.push(error);
  };
  const unsupported = () => {
    errors.push(new Error("No opener in this component fixture"));
  };
  const glyphForApp = (id: string) => glyphFromName(runtime.APPS[id]?.icon || "");
  const actions = createWindowActions(windows);
  const refresh = () => {
    const live = new Set(windows.windows());
    for (const [win, off] of frames)
      if (!live.has(win)) {
        off();
        frames.delete(win);
      }
    for (const win of live) if (!frames.has(win)) frames.set(win, win.onFrameEvent(refresh));
    for (const listener of listeners) listener();
  };
  const openApp = async (id: string) => {
    try {
      await runtime.openApp(id);
      refresh();
    } catch (error) {
      onError(id, error);
    }
  };
  const services: DesktopSessionServices = {
    quickLaunch: {
      desktopEnvironment,
      vfs,
      appsById: runtime.APPS,
      loadAppModule: runtime.loadAppModule,
      openApp,
      openEntry: unsupported,
      glyphForEntry: (entry) => resolveEntryGlyph(entry, runtime.iconForType(entry?.type)),
      glyphForApp,
      isMobile,
      isVertical,
      taskbarEdge,
      mediaConditionMatches,
      onMediaConditionChange,
      onError,
    },
    startMenu: {
      desktopEnvironment,
      appsById: runtime.APPS,
      vfsList: vfs.list,
      vfsStat: vfs.stat,
      isSharedPath: vfs.isSharedPath,
      appContextItems: (id) => (id ? (runtime.APPS[id]?.contextItems?.() ?? []) : []),
      glyphForEntry: (entry) => resolveEntryGlyph(entry, runtime.iconForType(entry.type)),
      openEntry: (entry) => (entry.appId ? openApp(entry.appId) : unsupported()),
      lockScreen: unsupported,
      showLogOffDialog: unsupported,
      openRunDialog: unsupported,
      onMetaTap: () => () => {},
      onOpened: () => {},
      isAppInputCaptured: () => false,
      onGlobalKeys: (callback) =>
        environment.services.keyboard.push("start-menu-toggle", callback, { tier: "global" }),
      isMobile,
      getEdge,
      workingArea,
      getIdentity: async () => ({}),
      mediaConditionMatches,
      prefersReducedMotion: () => environment.services.preferences.read().reducedMotion,
      cyberFx: () => false,
      controlBounds: (id) => {
        const find = (node: WidgetNode): WidgetNode | undefined =>
          node.state.content.elementId === id ? node : node.childNodes.map(find).find(Boolean);
        return bar ? (find(bar)?.measure() ?? null) : null;
      },
      scheduleFrame,
      onStartMenuCloseRequest: () => () => {},
    },
    showDesktop: { workingArea, listSemanticWindows: () => [...windows.windows()] },
    tray: { desktopEnvironment, isMobile, isVertical, taskbarEdge },
    taskButtons: {
      desktopEnvironment,
      appsById: runtime.APPS,
      listSemanticWindows: () => [...windows.windows()],
      onWindowsChanged: (callback) => {
        listeners.add(callback);
        return () => {
          listeners.delete(callback);
        };
      },
      isDesktopSwitching: () => false,
      closeWindow: (win) => {
        void actions.closeWindow(win).catch((error) => onError("close", error));
      },
      minimizeWindow: actions.minimizeWindow,
      restoreWindow: actions.restoreWindow,
      toggleMaximize: actions.toggleMaximize,
      appPath: runtime.appPath,
      glyphForApp,
      isMobile,
      canPreview: () => false,
      attachPreview: () => {},
      isVertical,
      taskbarEdge,
      scheduleFrame,
    },
    clock: {
      toggleAppVisibility: (id) => {
        void runtime.toggleAppVisibility(id).catch((error) => onError(id, error));
      },
      isMobile,
      isPageHidden: () => false,
      onVisibilityChange: () => () => {},
      mediaConditionMatches,
      onMediaConditionChange,
      scheduler: environment.services.scheduler,
    },
    taskbar: {
      desktopEnvironment,
      isMobile,
      taskbarEdge,
      isVertical,
      hostsEnabled: () => false,
      setHostedTaskbarDock: () => {},
      createDesktopPager: null,
      initEdge: (root) => {
        bar = root;
        return () => {
          bar = null;
        };
      },
      initTaskbarContextMenu: () => {},
      initVolume: () => () => {},
      edgeForPoint: () => "bottom",
      getEdge,
      applyEdge: null,
    },
  };
  const session = createDesktopSession({ ...options, services });
  return {
    ...session,
    refresh,
    errors,
    dispose() {
      for (const off of frames.values()) off();
      frames.clear();
      listeners.clear();
      session.dispose();
    },
  };
}
