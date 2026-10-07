import { windowGeometryKey } from "../../../gui/internal/window-frame/geometry-key.ts";
import {
  initializeWindowSize,
  placeWindow,
  cascadePosition as sharedCascadePosition,
  type WindowPlacementHost,
} from "./window-placement.ts";
import { isMobile } from "../../environment/internal/mobile.ts";
import { maximizeWindow, playRevealEffect } from "../../windows.ts";
import { bindWindowGestures } from "./index.ts";
import { installDocumentWindow } from "../../documents.ts";
import type { Menu, Window as SemanticWindow } from "../../../gui/toolkit.ts";
import { windowSystem as frameSystem } from "../../../gui/internal/widgets/window.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import { desktopFontsLoaded } from "../../../platform/renderer/dom/desktop-bootstrap.ts";
import { viewport } from "../../../platform/viewport.ts";
import {
  bindWindowFrame,
  installBrowserFrameBridges,
  registerSemanticWindow,
  semanticWindowHandle,
} from "./semantic-window.ts";
import { drainPendingWindowReveals } from "./deferred-window-reveals.ts";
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
import {
  createDomWindowRoot,
  type BrowserWindowPresentation,
} from "../../../platform/renderer/dom/desktop-window-root.ts";
import { fxEnabled } from "../../appearance/internal/window-effects.ts";

export function browserWindowRoot(
  environment: UiEnvironment,
  presentation: BrowserWindowPresentation,
): DesktopRootHost {
  installBrowserFrameBridges();
  return createDomWindowRoot(environment, {
    ...presentation,
    register: registerSemanticWindow,
    genieEnabled: () => fxEnabled("genie"),
    mount: (win, renderer, root, env) => widgetKernel(win).mount(renderer, root, env),
    frameId: (win) => frameSystem(win).frameId(),
    zIndex: (win) => frameSystem(win).authoredGeometry().zIndex,
  });
}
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
  revealFontReadyWindows(): void;
  dispose(): void;
}
interface BrowserWindowMountState {
  readonly dependencies: DesktopWindowMountDependencies;
  readonly mountedWindows: Set<SemanticWindow>;
  readonly fontReadyWindows: Map<
    SemanticWindow,
    { reveal: ReturnType<SemanticWindow["deferReveal"]>; sheet: boolean; onRevealed?: () => void }
  >;
  cascadeIndex: number;
  disposed: boolean;
}
function cascadePosition(state: BrowserWindowMountState) {
  return sharedCascadePosition(state.cascadeIndex++);
}
function isCachedWindowMounted(win: SemanticWindow): boolean {
  const frame = semanticWindowHandle(win);
  return win.lifecycle === "mounted" && (!frame || frame.isConnected());
}

/** One mount transaction and one semantic roster for every window kind and host. */
export function createDesktopWindowMounts(
  dependencies: DesktopWindowMountDependencies,
): BrowserWindowMounts {
  const state: BrowserWindowMountState = {
    dependencies,
    mountedWindows: new Set(),
    fontReadyWindows: new Map(),
    cascadeIndex: 0,
    disposed: false,
  };
  const mobile = isMobile();
  const composition: DesktopWindowComposition = {
    host: {
      async mountWindow(win, manifest) {
        const mounted = await dependencies.root.mountWindow(win, manifest);
        state.mountedWindows.add(win);
        win.own(() => {
          state.mountedWindows.delete(win);
          state.fontReadyWindows.delete(win);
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
  const mounts = createSemanticWindowMounts(composition, dependencies.windowSystem, (error) =>
    console.error("Late window mount cleanup failed", error),
  );
  // A titlebar menu the window was given before its frame could show one.
  const withTitleMenu = (win: SemanticWindow): SemanticWindow => {
    const menu = win.getMenu();
    if (menu && !titleMenus.has(win)) setTitleMenu(win, menu);
    return win;
  };
  return Object.freeze({
    mountWindow: (manifest, scope) => mounts.mountWindow(manifest, scope).then(withTitleMenu),
    mountExistingWindow: (win, manifest, scope) =>
      mounts.mountWindow(manifest, scope, win).then(withTitleMenu),
    getInstanceWindow: mounts.get,
    getSingletonWindow: (app) => mounts.get(app),
    clearInstanceCache: mounts.clear,
    getAllInstanceWindows: (app) => mounts.values(app),
    revealFontReadyWindows: () => drainPendingWindowReveals(state.fontReadyWindows),
    dispose() {
      if (state.disposed) return;
      state.disposed = true;
      state.fontReadyWindows.clear();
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
  const frame = semanticWindowHandle(appWindow);
  const current = () =>
    !state.disposed &&
    state.mountedWindows.has(appWindow) &&
    appWindow.lifecycle === "mounted" &&
    (!frame || frame.isConnected());
  if (!current()) throw new Error("Window realization became stale");
  const placement: WindowPlacementHost = {
    mobile,
    current,
    size: () => frame?.offsetSize() ?? appWindow.frame(),
    observeSize: (listener) => {
      if (frame) return frame.observeSize(listener);
      let active = true;
      appWindow.onResize(() => {
        if (!active || !current()) return;
        const size = appWindow.frame();
        listener(size.width, size.height);
      });
      return () => {
        active = false;
      };
    },
    microtask: queueMicrotask,
    viewport,
    nextPosition: () => cascadePosition(state),
    geometryKey: () => windowGeometryKey(appWindow, request.geometryKey),
    isSnapped: () => windowAnimationState(appWindow).snapRegion !== null,
    onGeometrySettled: (listener) =>
      frame
        ? frame.onGeomSettled(listener)
        : frameSystem(appWindow).onFrameEvent((event) => {
            if (event.type === "geometry-settled") listener();
          }),
    geometry: state.dependencies.geometry,
  };
  initializeWindowSize(appWindow, request, placement);

  if (frameSystem(appWindow).group()) {
    const { bindClusterDrag } = await import("./cluster.ts");
    if (!current()) throw new Error("Window realization became stale");
    bindClusterDrag(appWindow);
  }
  bindWindowGestures(appWindow);
  if (frame) bindWindowFrame(appWindow, frame, state.dependencies.windowSystem);

  if (request.modal || request.sheet) {
    await presentTransientWindow(appWindow, request, state.dependencies);
    return;
  } else placeWindow(appWindow, request, placement);

  const onRevealed = () => {
    if (!request.modal && !request.sheet) playRevealEffect([appWindow]);
  };
  if (!frame) await state.dependencies.environment.services.fonts.ready(["ui", "mono", "display"]);
  if (!current()) throw new Error("Window realization became stale");
  if (!frame || desktopFontsLoaded()) {
    frameSystem(appWindow).reveal(!!request.sheet);
    onRevealed();
  } else {
    state.fontReadyWindows.set(appWindow, {
      reveal: frameSystem(appWindow).deferReveal(),
      sheet: !!request.sheet,
      onRevealed,
    });
  }
  if (mobile && !request.modal && !request.sheet) maximizeWindow(appWindow);
}

export function setWindowIcon(win: SemanticWindow | null | undefined, imageUrl?: string | null) {
  if (win) frameSystem(win).setIconImage(imageUrl);
}

// A window's titlebar menu (`Window.menu`): the document machinery's title
// click, one installation per window.
const titleMenus = new WeakMap<SemanticWindow, () => void>();
export function setTitleMenu(win: SemanticWindow, menu: Menu | null): void {
  titleMenus.get(win)?.();
  titleMenus.delete(win);
  if (!menu) return;
  void import("../../documents.ts").then(({ installAuxiliaryTitleMenu }) => {
    if (win.getMenu() !== menu) return;
    titleMenus.set(win, installAuxiliaryTitleMenu(win, menu));
  });
}
