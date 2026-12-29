import { windowGeometryKey } from "../../../gui/internal/window-frame/geometry-key.ts";
import { setWindowTrayAnchor } from "./minimize-anchors.ts";
import { SheetOwnerRetired } from "./window-presentation-contract.ts";
import type {
  WindowPresentationPeer,
  WindowPresentationRequest,
} from "./window-presentation-contract.ts";
import {
  appWindowPlaces,
  initializeWindowSize,
  placeWindow,
  cascadePosition,
  type WindowPlacementHost,
} from "./window-placement.ts";
import { loadGeom, saveGeom } from "./window-geom-store.ts";
import { windowAnimationState } from "./window-state.ts";
import { isMobile } from "../../environment/internal/mobile.ts";
import { createWindowActions } from "./window-actions.ts";
import { maximizeWindow } from "../../windows.ts";
import { workingArea } from "./index.ts";
import { primaryScreen, screens } from "../../../platform/screens.ts";
import type { UiEnvironment, UiMount } from "../../../platform/ui-environment.ts";
import type { Dispose } from "../../../gui/widget-kernel.ts";
import { Window } from "../../../gui/toolkit.ts";
import type { WidgetNode } from "../../../gui/widget-kernel.ts";
import type { AppProcessScope } from "../../apps/internal/app-registry-types.ts";
import type { DesktopWindowSystem } from "./desktop-window-system.ts";
import {
  clearWindowPolicyState,
  setWindowCloseAction,
  setWindowUserClosed,
} from "./window-policy-state.ts";
import { WindowMountCache } from "./window-mount-cache.ts";
import type { WindowManifest } from "./window-mount-contract.ts";
import type { DocumentCfg } from "../../documents/model.ts";
import { WindowDocument } from "../../../gui/internal/document.ts";
import { documentWindowConfig } from "../../documents/internal/document-window-config.ts";
import { windowSystem as frameSystem } from "../../../gui/internal/widgets/window.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { windowFrameNode } from "../../../gui/internal/window-frame/frame-node.ts";

export interface DesktopRootHost {
  /** Realize one semantic root. Browser implementations may be async only
   * because the DOM renderer is loaded lazily to keep importing this shared
   * transaction headless-safe. */
  mountWindow(appWindow: Window, presentation?: WindowManifest): UiMount | Promise<UiMount>;
  presentWindow?(appWindow: Window, request: WindowPresentationRequest): WindowPresentationPeer;
  /** The window system has registered `appWindow`: the host binds whatever
   * it keeps beside the window (the DOM frame's observers). */
  attachWindow(appWindow: Window): void;
  /** Settles when windows may appear: the browser's font-ready batch, the
   * desktop's fonts elsewhere. A window mounted earlier waits for it. */
  revealReady(): Promise<void>;
}

/** The root every host without a presentation layer of its own uses: the
 * environment mounts the window, and it may appear once the fonts are ready. */
export function environmentRootHost(environment: UiEnvironment): DesktopRootHost {
  return Object.freeze({
    mountWindow: (appWindow: Window) => environment.mount(appWindow),
    attachWindow() {},
    revealReady: () => environment.services.fonts.ready(["ui", "mono", "display"]),
  });
}

export interface NormalWindowAdmissionRequest {
  readonly center: boolean;
  readonly persistentGeometry: boolean;
}

export interface NormalWindowPresentationRequest {
  readonly app: string;
  readonly title: string;
  readonly width: number | null;
  readonly height: number | null;
  readonly contentWidth: number | null;
  readonly contentHeight: number | null;
  readonly noResize: boolean;
  /** The frame's smallest size (the manifest's `minWidth`/`minHeight` when
   *  a number), or null for the renderer's floor. */
  readonly minWidth: number | null;
  readonly minHeight: number | null;
  readonly exactInitialSize: boolean;
  readonly aspectBody: boolean;
  readonly center: boolean;
  readonly defaultRightInset: WindowManifest["defaultRightInset"];
  readonly geometryKey: string | null;
  readonly position: { readonly left: number; readonly top: number } | null;
  readonly modal: boolean;
  readonly sheet: Window | null;
  readonly dialog: WindowManifest["dialog"];
}

export interface DesktopWindowComposition {
  readonly host: Pick<DesktopRootHost, "mountWindow" | "presentWindow">;
  readonly admission: {
    admitWindow(request: NormalWindowAdmissionRequest): void;
  };
  readonly presentation: {
    readonly mobile: boolean;
    isWindowMounted(appWindow: Window): boolean;
    completeWindowMount(
      appWindow: Window,
      request: NormalWindowPresentationRequest,
    ): void | Promise<void>;
  };
  /** Optional finite document policy. Browser-only title chrome remains in the
   * browser adapter; native compositions explicitly install what they own. */
  readonly transients?: boolean;
  readonly documents?: {
    install(
      appWindow: Window,
      config: DocumentCfg,
      options: { readonly ownerClose?: () => void | Promise<void> },
    ): Dispose;
  };
}

export interface SemanticWindowMounts {
  mountWindow(
    manifest: WindowManifest,
    processScope: AppProcessScope | null,
    existingWindow?: Window,
  ): Promise<Window>;
  get(appId: string, instanceKey?: string | number | null): Window | null;
  clear(appId: string, instanceKey?: string | number | null): void;
  values(appId?: string): Window[];
  dispose(): void;
}

/** Root realization with the original shared size, placement and persistence policy. */
export function environmentDesktopWindowComposition(
  environment: UiEnvironment,
  documents?: DesktopWindowComposition["documents"],
): DesktopWindowComposition {
  let cascadeIndex = 0;
  const mobile = isMobile();
  /** The windows this composition has placed, while they are mounted. */
  const placed = new Set<Window>();
  const screen = () =>
    screens().length > 1
      ? primaryScreen()
      : { left: 0, top: 0, ...environment.services.geometry.read() };
  return Object.freeze({
    host: Object.freeze({
      mountWindow: (appWindow: Window) => environment.mount(appWindow),
    }),
    admission: Object.freeze({
      admitWindow() {},
    }),
    presentation: Object.freeze({
      mobile,
      completeWindowMount: (appWindow: Window, request: NormalWindowPresentationRequest) => {
        const placement: WindowPlacementHost = {
          mobile,
          current: () => !environment.disposed && appWindow.lifecycle === "mounted",
          size: () => appWindow.frame(),
          observeSize: (listener) => {
            let active = true;
            appWindow.onOwnResize(() => {
              if (!active || appWindow.lifecycle !== "mounted") return;
              const size = appWindow.frame();
              listener(size.width, size.height);
            });
            return () => {
              active = false;
            };
          },
          microtask: (callback) => {
            appWindow.own(environment.services.scheduler.microtask(callback));
          },
          screen,
          nextPosition: () => {
            const { left, top } = screen();
            const step = cascadePosition(cascadeIndex++);
            return { left: left + step.left, top: top + step.top };
          },
          geometryKey: () => windowGeometryKey(appWindow, request.geometryKey),
          appWindowPlaces: () => appWindowPlaces(appWindow, placed),
          isSnapped: () => {
            const state = windowAnimationState(appWindow);
            return state.snapRegion !== null || state.coversScreen;
          },
          onGeometrySettled: (listener) =>
            frameSystem(appWindow).onFrameEvent((event) => {
              if (event.type === "geometry-settled") listener();
            }),
          geometry: { load: loadGeom, save: saveGeom },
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
        placeWindow(appWindow, request, placement);
        placed.add(appWindow);
        appWindow.own(() => void placed.delete(appWindow));
      },
      isWindowMounted: (appWindow: Window) => appWindow.lifecycle === "mounted",
    }),
    ...(documents ? { documents } : {}),
  });
}

/** The shared document chrome's configuration a manifest asks for (an
 *  editor's DocumentCfg), or null. A `WindowDocument` (a document kind's
 *  document, `lib/documents`) is not one: the window it is given to installs
 *  its own chrome when it is made. */
function documentCfgOf(manifest: WindowManifest): DocumentCfg | null {
  const shown = manifest.document;
  return shown && !(shown instanceof WindowDocument) ? shown : null;
}

/** The document a manifest's window is made to show (`WindowOptions.document`). */
function windowDocumentOf(manifest: WindowManifest): WindowDocument | null {
  return manifest.document instanceof WindowDocument ? manifest.document : null;
}

function admissionRequest(manifest: WindowManifest): NormalWindowAdmissionRequest {
  return Object.freeze({
    center: manifest.center !== undefined,
    persistentGeometry: manifest.rememberGeom !== undefined,
  });
}

function presentationRequest(manifest: WindowManifest): NormalWindowPresentationRequest {
  return Object.freeze({
    app: manifest.app,
    title: manifest.title,
    modal: manifest.modal === true,
    sheet: manifest.sheet ?? null,
    dialog: manifest.dialog,
    width: manifest.width ?? null,
    height: manifest.height ?? null,
    contentWidth: manifest.contentWidth ?? null,
    contentHeight: manifest.contentHeight ?? null,
    noResize: manifest.noResize === true,
    minWidth: typeof manifest.minWidth === "number" ? manifest.minWidth : null,
    minHeight: typeof manifest.minHeight === "number" ? manifest.minHeight : null,
    exactInitialSize: manifest.exactInitialSize === true,
    aspectBody: !!manifest.aspectBody,
    center: manifest.center === true,
    defaultRightInset: manifest.defaultRightInset,
    geometryKey: manifest.rememberGeom === false ? null : cacheKey(manifest),
    position: manifest.position ?? null,
  });
}

type BodyPart = WidgetNode | null | undefined;
type BodyNode = BodyPart | BodyPart[];

function cacheKey(manifest: WindowManifest): string | null {
  if (manifest.instanceKey != null) return `${manifest.app}:${String(manifest.instanceKey)}`;
  return manifest.singleton ? manifest.app : null;
}

const MANIFEST_KEYS = new Set<keyof WindowManifest>([
  "app",
  "title",
  "label",
  "labelSuffix",
  "minId",
  "minimized",
  "noResize",
  "resizeY",
  "noClose",
  "noMinimize",
  "noMaximize",
  "noCollapse",
  "noTitlebar",
  "dragAnywhere",
  "noActivate",
  "noTaskButton",
  "utility",
  "toolWindow",
  "seeThrough",
  "compact",
  "paper",
  "sticky",
  "alwaysOnTop",
  "modal",
  "sheet",
  "dialog",
  "trayId",
  "aspectBody",
  "exactInitialSize",
  "minWidth",
  "minHeight",
  "contentWidth",
  "contentHeight",
  "width",
  "height",
  "center",
  "position",
  "defaultRightInset",
  "startClosed",
  "userClosed",
  "group",
  "groupLead",
  "mobileGroupStack",
  "independentClose",
  "mobileClusterSeparator",
  "dockTo",
  "dockSide",
  "dockAlign",
  "dockFitHeight",
  "dockFitWidth",
  "onClose",
  "isolated",
  "document",
  "singleton",
  "instanceKey",
  "rememberGeom",
  "body",
  "prepare",
  "setup",
]);

export function assertNormalWindowManifest(
  manifest: WindowManifest,
  options: { readonly documents: boolean; readonly transients?: boolean } = { documents: false },
): void {
  for (const key of Object.keys(manifest))
    if (!MANIFEST_KEYS.has(key as keyof WindowManifest))
      throw new Error(`Unsupported normal-window manifest capability: ${key}`);
  if ((manifest.modal || manifest.sheet) && !options.transients)
    throw new Error("This desktop window composition admits normal application windows only");
  if (documentCfgOf(manifest) && !options.documents)
    throw new Error("This desktop window composition does not provide document policy");
}

/** Renderer-neutral normal-window mount/cache owner. Concrete root placement
 * is injected; semantic roster and lifecycle remain DesktopWindowSystem-owned. */
export function createSemanticWindowMounts(
  composition: DesktopWindowComposition,
  windowSystem: DesktopWindowSystem,
  reportLateError: (error: unknown) => void,
): SemanticWindowMounts {
  const actions = createWindowActions(windowSystem);
  const mounted = new Set<Window>();
  const cache = new WindowMountCache<string, Window>(
    (appWindow) =>
      appWindow.lifecycle === "mounted" &&
      windowSystem.registration(appWindow)?.current() === true &&
      composition.presentation.isWindowMounted(appWindow),
    (appWindow) => {
      appWindow.dispose();
    },
    reportLateError,
  );
  let disposed = false;
  const isDisposed = (): boolean => disposed;

  const mountWindow = async (
    manifest: WindowManifest,
    processScope: AppProcessScope | null,
    existingWindow?: Window,
  ): Promise<Window> => {
    if (disposed) throw new Error("Semantic window mounts have been disposed");
    if (!manifest.app) throw new Error("Window app identity is required");
    if (processScope && processScope.appId !== manifest.app)
      throw new Error(`Window mount owner ${processScope.appId} does not match ${manifest.app}`);
    if (processScope && !processScope.current())
      throw new Error("Window mount ownership became stale");
    assertNormalWindowManifest(manifest, {
      documents: composition.documents !== undefined,
      transients: composition.transients,
    });
    if (manifest.modal && manifest.sheet)
      throw new Error("A window cannot be both modal and a sheet");
    if (manifest.sheet && manifest.sheet.lifecycle !== "mounted")
      throw new Error("Sheet parent is not mounted");
    composition.admission.admitWindow(admissionRequest(manifest));
    // A prebuilt Form keeps its exact identity. Its instanceKey can still
    // identify a document inode, but must not substitute a cached window
    // (or share that window's lifetime with another run).
    const key = existingWindow ? null : cacheKey(manifest);
    if (key) {
      const existing = cache.get(key);
      if (existing) {
        if (!processScope || processScope.ownsWindow(existing)) return existing;
        cache.clear(key);
        existing.dispose();
      }
    }
    const create = () => createWindow(manifest, processScope, existingWindow);
    return key ? cache.mount(key, create) : cache.run(create);
  };

  const createWindow = async (
    manifest: WindowManifest,
    processScope: AppProcessScope | null,
    existingWindow?: Window,
  ): Promise<Window> => {
    const documentCfg = documentCfgOf(manifest);
    const windowDocument = windowDocumentOf(manifest);
    const appWindow =
      existingWindow ??
      new Window({
        ...(windowDocument ? { document: windowDocument } : {}),
        frame: {
          name: manifest.title,
          label: manifest.label,
          labelSuffix: manifest.labelSuffix,
          group: manifest.group,
          groupLead: manifest.groupLead,
          mobileGroupStack: manifest.mobileGroupStack,
          independentClose: manifest.independentClose,
          mobileClusterSeparator: manifest.mobileClusterSeparator,
          minId: manifest.minId,
          dockTo: manifest.dockTo,
          dockSide: manifest.dockSide,
          dockAlign: manifest.dockAlign,
          dockFitHeight: manifest.dockFitHeight,
          dockFitWidth: manifest.dockFitWidth,
          noResize: manifest.noResize,
          resizeY: manifest.resizeY,
          noClose: manifest.noClose,
          noMinimize: manifest.noMinimize,
          noMaximize: manifest.noMaximize,
          noCollapse: manifest.noCollapse || !!manifest.dialog,
          dialog: manifest.dialog,
          noTitlebar: manifest.noTitlebar || !!manifest.sheet,
          sheet: !!manifest.sheet,
          dragAnywhere: manifest.dragAnywhere,
          noActivate: manifest.noActivate,
          noTaskButton: manifest.noTaskButton,
          utility: manifest.utility,
          compact: manifest.compact,
          paper: manifest.paper,
          sticky: manifest.sticky,
          alwaysOnTop: manifest.alwaysOnTop,
          minWidth: manifest.minWidth,
          minHeight: manifest.minHeight,
          aspectBody: manifest.aspectBody,
          mobile: composition.presentation.mobile,
          minimized: manifest.minimized,
          document: !!documentCfg,
          documentIcon: documentCfg?.fileIcon,
        },
      });
    // A document kind's document gave the window its chrome's configuration
    // and file as it was made (lib/documents' install): it mounts with them
    // as an editor's manifest `document:` and `instanceKey` would.
    const shown = windowDocument ? documentWindowConfig(appWindow) : {};
    const chromeCfg = documentCfg ?? shown.document ?? null;
    const instanceKey = manifest.instanceKey ?? shown.instanceKey;
    let uiMount: UiMount | null = null;
    let releaseOwnership: (() => void) | null = null;
    let unregister: (() => void) | null = null;
    try {
      const rawBody = typeof manifest.body === "function" ? manifest.body() : manifest.body;
      const body =
        rawBody && typeof (rawBody as Promise<BodyNode>).then === "function"
          ? await (rawBody as Promise<BodyNode>)
          : (rawBody as BodyNode);
      if (isDisposed() || (processScope && !processScope.current()))
        throw new Error("Window mount ownership became stale");
      if (Array.isArray(body)) {
        for (const part of body) if (part) appWindow.child(part);
      } else if (body) appWindow.child(body);

      if (manifest.sheet) frameSystem(appWindow).prepareSheet();
      else if (manifest.modal) frameSystem(appWindow).prepareModal();
      uiMount = await composition.host.mountWindow(appWindow, manifest);
      if (isDisposed() || (processScope && !processScope.current()))
        throw new Error("Window mount ownership became stale");
      mounted.add(appWindow);
      frameSystem(appWindow).configure({
        app: manifest.app,
        instanceKey,
        startClosed: manifest.startClosed,
        userClosed: manifest.userClosed,
      });
      // A tray-resident window minimizes into its tray icon.
      setWindowTrayAnchor(appWindow, manifest.trayId);
      // A document window's own close (onClose) runs after the document
      // chrome has asked about a draft (closeDocumentWindow hands it back).
      setWindowCloseAction(appWindow, chromeCfg ? null : (manifest.onClose ?? null));
      setWindowUserClosed(appWindow, manifest.userClosed === true);
      if (manifest.width != null || manifest.height != null)
        appWindow.setGeometry({
          ...(manifest.width != null ? { width: manifest.width } : {}),
          ...(manifest.height != null ? { height: manifest.height } : {}),
        });
      const registration = windowSystem.register(appWindow);
      unregister = registration.unregister;
      appWindow.own(actions.bindWindowFrameActions(appWindow));
      // An app window carries the Window commands (owned tool windows
      // included); a dialog, sheet or alert is no app window and has none.
      // Added here, before `setup` builds the view, so a view rebuild keeps them.
      const frameDialog = widgetKernel(windowFrameNode(appWindow)).state.content.windowFrame
        ?.dialog;
      if (!manifest.modal && !manifest.sheet && !manifest.dialog && !frameDialog)
        appWindow.own(actions.bindWindowCommands(appWindow));
      // A sheet or modal a program shows is edited like any of its windows:
      // it has the Edit commands (not the Window ones). The Dialog service's
      // own dialogs keep their keys to themselves.
      else if (!manifest.dialog && !frameDialog) appWindow.own(actions.bindEditCommands(appWindow));
      releaseOwnership = processScope?.ownWindow(appWindow) ?? null;
      let ownershipCurrent = releaseOwnership !== null;
      appWindow.own(() => {
        mounted.delete(appWindow);
        // Window-close settlement is synchronous with mounted disposal. Let it
        // observe the exact process acquisition, then retire that acquisition
        // before any later task can reuse this semantic identity.
        queueMicrotask(() => {
          if (!ownershipCurrent) return;
          ownershipCurrent = false;
          try {
            releaseOwnership?.();
          } catch (error) {
            reportLateError(error);
          }
        });
        clearWindowPolicyState(appWindow);
        registration.unregister();
      });
      if (chromeCfg) {
        if (!composition.documents)
          throw new Error("This desktop window composition does not provide document policy");
        const ownerClose = manifest.onClose;
        const disposeDocumentPolicy = composition.documents.install(
          appWindow,
          chromeCfg,
          ownerClose ? { ownerClose: () => ownerClose(appWindow) } : {},
        );
        appWindow.own(disposeDocumentPolicy);
      }
      manifest.prepare?.(appWindow);
      await composition.presentation.completeWindowMount(appWindow, presentationRequest(manifest));
      // Retired once off its desktop (a Form whose Unload runs still owns
      // its sheets).
      if (manifest.sheet && !frameSystem(manifest.sheet).onDesktop())
        throw new SheetOwnerRetired(manifest.sheet);
      if (
        isDisposed() ||
        !registration.current() ||
        (processScope && !processScope.ownsWindow(appWindow))
      )
        throw new Error("Window mount ownership became stale");
      await manifest.setup?.(appWindow);
      if (
        isDisposed() ||
        !registration.current() ||
        (processScope && !processScope.ownsWindow(appWindow))
      )
        throw new Error("Window mount ownership became stale");
      return appWindow;
    } catch (error) {
      const failures: unknown[] = [error];
      try {
        releaseOwnership?.();
        releaseOwnership = null;
      } catch (cleanupError) {
        failures.push(cleanupError);
      }
      try {
        unregister?.();
      } catch (cleanupError) {
        failures.push(cleanupError);
      }
      mounted.delete(appWindow);
      try {
        if (uiMount) uiMount.dispose();
        else appWindow.dispose();
      } catch (cleanupError) {
        failures.push(cleanupError);
      }
      if (failures.length === 1) throw error;
      throw new AggregateError(failures, "Semantic window mount rollback failed");
    }
  };

  const mounts: SemanticWindowMounts = {
    mountWindow,
    get: (appId: string, instanceKey?: string | number | null) =>
      cache.get(instanceKey != null ? `${appId}:${String(instanceKey)}` : appId),
    clear: (appId: string, instanceKey?: string | number | null) => {
      cache.clear(instanceKey != null ? `${appId}:${String(instanceKey)}` : appId);
    },
    values: (appId?: string) =>
      cache.values().filter((appWindow) => appId === undefined || appWindow.app() === appId),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      const failures: unknown[] = [];
      try {
        cache.dispose();
      } catch (error) {
        failures.push(error);
      }
      for (const appWindow of Array.from(mounted)) {
        mounted.delete(appWindow);
        try {
          appWindow.dispose();
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1)
        throw new AggregateError(failures, "Semantic window mounts disposal failed");
    },
  };
  return Object.freeze(mounts);
}
