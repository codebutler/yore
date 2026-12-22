import { watchWindowResponsiveness } from "./not-responding.ts";
import { windowGeometryKey } from "../../../gui/internal/window-frame/geometry-key.ts";
import {
  appWindowPlaces,
  initializeWindowSize,
  placeWindow,
  cascadePosition as sharedCascadePosition,
  type WindowPlacementHost,
} from "./window-placement.ts";
import { isMobile } from "../../environment/internal/mobile.ts";
import { maximizeWindow, playRevealEffect } from "../../windows.ts";
import { bindWindowGestures, workingArea } from "./index.ts";
import { installDocumentWindow } from "../../documents.ts";
import type { Window as SemanticWindow } from "../../../gui/toolkit.ts";
import { windowSystem as frameSystem } from "../../../gui/internal/widgets/window.ts";
import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import { primaryScreen } from "../../../platform/screens.ts";
import { windowAnimationState } from "./window-state.ts";
import type { DesktopWindowSystem } from "./desktop-window-system.ts";
import type { AppProcessScope } from "../../apps/internal/app-registry-types.ts";
import type { WindowGeometryStore, WindowManifest } from "./window-mount-contract.ts";
import {
  createSemanticWindowMounts,
  type DesktopWindowComposition,
  type DesktopRootHost,
  type NormalWindowPresentationRequest,
} from "./semantic-window-mounts.ts";
import { presentTransientWindow } from "./transient-window-presentation.ts";
export type { WindowGeometryStore, WindowManifest } from "./window-mount-contract.ts";

export interface DesktopWindowMountDependencies {
  readonly environment: UiEnvironment;
  readonly windowSystem: DesktopWindowSystem;
  readonly geometry: WindowGeometryStore;
  readonly root: DesktopRootHost;
}
export interface BrowserWindowMounts {
  mountExistingWindow(
    win: SemanticWindow,
    manifest: WindowManifest,
    scope: AppProcessScope | null,
  ): Promise<SemanticWindow>;
  mountWindow(manifest: WindowManifest, scope: AppProcessScope | null): Promise<SemanticWindow>;
  getInstanceWindow(appId: string, instanceKey?: string | number | null): SemanticWindow | null;
  getSingletonWindow(appId: string): SemanticWindow | null;
  clearInstanceCache(appId: string, instanceKey?: string | number | null): void;
  getAllInstanceWindows(appId: string): SemanticWindow[];
  dispose(this: void): void;
}
interface BrowserWindowMountState {
  readonly dependencies: DesktopWindowMountDependencies;
  readonly mountedWindows: Set<SemanticWindow>;
  cascadeIndex: number;
  disposed: boolean;
}
function cascadePosition(state: BrowserWindowMountState) {
  return sharedCascadePosition(state.cascadeIndex++);
}
function isCachedWindowMounted(win: SemanticWindow): boolean {
  return win.lifecycle === "mounted";
}

/** One mount transaction and one semantic roster for every window kind and host. */
export function createDesktopWindowMounts(
  dependencies: DesktopWindowMountDependencies,
): BrowserWindowMounts {
  const state: BrowserWindowMountState = {
    dependencies,
    mountedWindows: new Set(),
    cascadeIndex: 0,
    disposed: false,
  };
  const mobile = isMobile();
  const composition: DesktopWindowComposition = {
    host: {
      async mountWindow(win, manifest) {
        const mounted = await dependencies.root.mountWindow(win, manifest);
        state.mountedWindows.add(win);
        win.own(watchWindowResponsiveness(win, dependencies.environment.services.scheduler));
        win.own(() => {
          state.mountedWindows.delete(win);
        });
        return mounted;
      },
    },
    transients: true,
    documents: {
      install(win, config, options) {
        installDocumentWindow(win, config, options);
        return () => {};
      },
    },
    admission: { admitWindow() {} },
    presentation: {
      mobile,
      isWindowMounted: isCachedWindowMounted,
      completeWindowMount: (win, request) =>
        completeBrowserNormalWindow(state, win, request, mobile),
    },
  };
  const mounts = createSemanticWindowMounts(composition, dependencies.windowSystem, (error) => {
    console.error("Late window mount cleanup failed", error);
  });
  return Object.freeze({
    mountWindow: (manifest, scope) => mounts.mountWindow(manifest, scope),
    mountExistingWindow: (win, manifest, scope) => mounts.mountWindow(manifest, scope, win),
    getInstanceWindow: mounts.get.bind(mounts),
    getSingletonWindow: (app) => mounts.get(app),
    clearInstanceCache: mounts.clear.bind(mounts),
    getAllInstanceWindows: (app) => mounts.values(app),
    dispose() {
      if (state.disposed) return;
      state.disposed = true;
      mounts.dispose();
    },
  } satisfies BrowserWindowMounts);
}
async function completeBrowserNormalWindow(
  state: BrowserWindowMountState,
  appWindow: SemanticWindow,
  request: NormalWindowPresentationRequest,
  mobile: boolean,
): Promise<void> {
  const current = () =>
    !state.disposed && state.mountedWindows.has(appWindow) && appWindow.lifecycle === "mounted";
  if (!current()) throw new Error("Window realization became stale");
  const placement: WindowPlacementHost = {
    mobile,
    current,
    size: () => appWindow.frame(),
    observeSize: (listener) => {
      let active = true;
      appWindow.onOwnResize(() => {
        if (!active || !current()) return;
        const size = appWindow.frame();
        listener(size.width, size.height);
      });
      return () => {
        active = false;
      };
    },
    microtask: (callback) => {
      queueMicrotask(callback);
    },
    screen: primaryScreen,
    nextPosition: () => cascadePosition(state),
    geometryKey: () => windowGeometryKey(appWindow, request.geometryKey),
    appWindowPlaces: () => appWindowPlaces(appWindow, state.mountedWindows),
    isSnapped: () => {
      const state = windowAnimationState(appWindow);
      return state.snapRegion !== null || state.coversScreen;
    },
    onGeometrySettled: (listener) =>
      frameSystem(appWindow).onFrameEvent((event) => {
        if (event.type === "geometry-settled") listener();
      }),
    geometry: state.dependencies.geometry,
    workArea: () => workingArea(appWindow.frame()),
    maximize: () => {
      maximizeWindow(appWindow);
    },
    onGestureStart: (listener) =>
      frameSystem(appWindow).onFrameEvent((event) => {
        if (event.type === "drag-start" || event.type === "resize-start") listener();
      }),
  };
  initializeWindowSize(appWindow, request, placement);

  if (frameSystem(appWindow).group()) {
    const { bindClusterDrag } = await import("./cluster.ts");
    if (!current()) throw new Error("Window realization became stale");
    bindClusterDrag(appWindow);
  }
  bindWindowGestures(appWindow);
  state.dependencies.root.attachWindow(appWindow);

  if (request.modal || request.sheet) {
    await presentTransientWindow(appWindow, request, state.dependencies);
    return;
  } else placeWindow(appWindow, request, placement);

  // One reveal gate on every host. A window the program hides (or shows)
  // before the gate opens keeps that choice: the deferred reveal is dropped.
  const reveal = frameSystem(appWindow).deferReveal();
  const sheet = !!request.sheet;
  void state.dependencies.root.revealReady().then(
    () => {
      if (reveal.reveal(sheet)) playRevealEffect([appWindow]);
    },
    (error: unknown) => {
      console.error("[mountWindow] the desktop could not ready its fonts:", error);
      reveal.reveal(sheet);
    },
  );
  if (mobile) maximizeWindow(appWindow, true);
}

export function setWindowIcon(win: SemanticWindow | null | undefined, imageUrl?: string | null) {
  if (win) frameSystem(win).setIconImage(imageUrl);
}
