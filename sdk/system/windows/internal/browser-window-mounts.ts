import {
  initializeWindowSize,
  placeWindow,
  cascadePosition as sharedCascadePosition,
  DEFAULT_WIDTH,
  DEFAULT_HEIGHT,
  type WindowPlacementHost,
} from "./window-placement.ts";
import { planInitialWindowSize } from "./window-size-plan.ts";
// mountWindow(manifest) — creates a <yore-window> from JS and inserts it into
// the desktop. Replaces the per-app <yore-window> blocks that used to live
// in index.html: apps now own their own markup top-to-bottom.
//
// Manifest fields mirror the old HTML attributes:
//   app           — stable app id (e.g. 'notes', 'cards'). Set as the
//                   `app=""` attribute on yore-window so per-app CSS can
//                   target it via @scope (yore-window[app="<id>"])
//                   instead of relying on title (titles can vary —
//                   Notes uses the file path as its title, chat opens
//                   per-room/per-buddy windows, etc.).
//   title         — window title (required)
//   label         — optional title-bar label override
//   labelSuffix   — optional " / ARCHIVE"-style suffix
//   minId         — id for the matching task button (default: derived from title)
//   minimized     — start minimized (boolean)
//   noResize      — suppress the resize handle (boolean)
//   resizeY       — y-axis-only resize handle (boolean)
//   noClose       — hide the close (×) titlebar button (boolean)
//   noMinimize    — hide the minimize (_) titlebar button (boolean)
//   noMaximize    — hide the maximize (□) titlebar button (boolean)
//   noCollapse    — hide the collapse titlebar button (boolean)
//   noTitlebar    — suppress the whole titlebar (boolean). Drag then
//                   wires on the yore-window itself, skipping interactive
//                   targets (textarea, inputs, [data-no-drag]). The app
//                   supplies its own close affordance (e.g. Stickies).
//   dragAnywhere  — extend the no-titlebar drag wiring to a windowed
//                   (titlebar-having) app: pointerdown anywhere on the
//                   yore-window starts a drag using the SAME codepath as
//                   the titlebar (close/min/max/textarea/etc. are still
//                   skipped). Use for overlay-style apps whose body is
//                   the drag affordance — e.g. Butler's character sprite.
//   noTaskButton  — skip the taskbar task-button entirely (boolean).
//                   Pair with trayId for tray-only apps whose
//                   minimize FLIP morphs into a tray icon instead.
//   sticky        — mark as a sticky-note-layer window (boolean). Pinned
//                   to the z-band between desktop and normal windows so
//                   focused stickies stay below any visible app window.
//                   Pair with `noTaskButton: true` for the canonical
//                   Stickies app behavior.
//   utility       — mark as a utility window (boolean). Renders with a
//                   compact titlebar via the `utility` attribute, used
//                   by short-lived dialogs (Info, Preferences,
//                   connection prompts) where the full chrome reads as
//                   too heavy.
//   compact       — compact titlebar metrics only (boolean): the same
//                   14px bar / 8px buttons / 11px title as `utility`,
//                   WITHOUT utility's behavioral semantics (mobile
//                   drag/resize allowance, the `utility` attribute).
//                   For grouped panel clusters (Amp) whose chrome should
//                   read smaller but which are otherwise normal windows.
//   paper         — closed paper-note structural chrome variant for
//                   Stickies' borderless note look. See
//                   the renderer-owned `.yore-window[skin="paper"]`
//                   frame rules and shadow-adopted paper scrollbar rules.
//   alwaysOnTop   — mark as an always-on-top window (boolean). Pinned
//                   to a z-band above normal windows (but below modals
//                   and the taskbar) so the window stays visible while
//                   other apps are interacted with. Use sparingly — for
//                   persistent companions like Butler, not standard apps.
//   modal         — host the yore-window inside a fixed-position toolkit host
//                   div (boolean) instead of appending to #content — top-of-
//                   stack z-index, a real backdrop element, an outside-inert
//                   focus trap, and Esc are all reimplemented mechanism (no
//                   native <dialog>/showModal() involved). yore-window still
//                   provides all chrome. The teardown fn lands on
//                   the handle's modal policy state; Esc / backdrop route
//                   through the handle's dialog-dismiss action (set by the
//                   dialog helper). See
//                   the platform renderer's modal host capability.
//   sheet         — a yore-window (the value) to attach this window to as a
//                   sheet: appended to #content, dims the parent's body
//                   (inert), and follows its geometry. Dismiss-on-parent-gone
//                   routes through the handle's dialog-dismiss action;
//                   teardown is held in the handle's sheet policy state.
//                   Mutually exclusive with `modal`.
//   classNames    — extra space-separated CSS classes added to the
//                   yore-window (e.g. 'yore-dialog' for dialog styling/sizing).
//   noActivate    — opt out of the window activation stack (boolean). The
//                   window never becomes .active, doesn't bringToFront on
//                   pointerdown, and doesn't swallow the first click on a
//                   body control. For transient overlays (dialogs/sheets)
//                   that own their stacking via the modal host / sheet sync.
//   trayId        — tray icon id this window animates toward when
//                   minimized (used when noTaskButton is set).
//   aspectBody    — "W/H": lock the BODY to a fixed ratio during user
//                   resize (width drives, height derives + chrome) and
//                   keep the manifest width/height exact (no grid
//                   snap). For fixed-aspect canvases (TIC-80).
//   minWidth      — px floor for user resize (default 220).
//   minHeight     — px floor for user resize (default 60). Apps with
//                   mandatory chrome (toolbar + statusbar) bump this.
//   width, height — initial pixel dimensions. Apps must provide one
//                   (or both) — without an explicit width, the
//                   absolute-positioned yore-window gets sized by
//                   (viewport - left), which makes the window
//                   visually shrink when dragged near the right edge.
//                   Fallback DEFAULT_WIDTH/DEFAULT_HEIGHT kick in if
//                   neither is set, with a warn so the author sees
//                   they're using the default. Skipped on mobile (auto-
//                   maximize wins) and on noResize windows (fixed-size
//                   dialogs that shrink-to-fit their body content —
//                   sign-on, dial-up, prefs, etc.).
//   exactInitialSize — keep manifest width/height exact instead of rounding
//                   them to the desktop grid. Use for pixel stages whose
//                   frame includes non-grid chrome dimensions but whose user
//                   resize remains free-form (unlike aspectBody).
//   center        — center the window on the viewport instead of
//                   cascading from the top-left. Measured after body
//                   insertion so shrink-to-fit dialogs land centered
//                   based on their actual rendered size.
//   startClosed   — mount the window populated + hidden, with the
//                   "closed" state set. Eager apps that need to exist
//                   for layout but shouldn't appear in the taskbar
//                   until the user launches them use this.
//   group         — group name (for clustered windows like the Amp cluster)
//   groupLead     — mark as the lead of a group (boolean)
//   dockTo        — title of the cluster member this window docks against
//                   (sets data-dock-to so the dock topology knows the
//                    parent; subordinates without it get assigned a
//                    bottom-chain default on first interaction).
//   dockSide      — top | bottom | left | right — which edge of dockTo we
//                   sit against. Default: bottom.
//   dockAlign     — start | center | end — cross-axis alignment against
//                   the parent edge. Default 'start' replicates the
//                   legacy behavior (align leading edges; for top/bottom
//                   docks also inherit the parent's width). 'center' /
//                   'end' keep the child's own size and place it along
//                   the parent's edge; use these when the docked window
//                   is intentionally narrower or wider than its parent.
//   dockFitHeight — pin a left/right-docked panel's bottom to the adjacent
//                   column (Amp's Playlist tracks Amp+Viz). Boolean true
//                   writes `dock-fit-height="column"`; a string writes that
//                   value. Cluster reads presence, not the spelling.
//   dockFitWidth  — inherit the dock parent's width on a top/bottom
//                   start-align. False writes `dock-fit-width="false"` so
//                   the child keeps its own width (Amp's Sequencer).
//   userClosed    — start hidden, surviving cluster show/restore (i.e.
//                   the panel is "off by default", revealable via an
//                   explicit toggle but not by the lead being shown).
//   onClose       — optional (win) => void override for the X button.
//                   The default for × is DESTROY (fade out + remove from
//                   the DOM; the registry then sweeps the app unless a tray
//                   icon / active visual keeps it running). Setting onClose
//                   replaces that destroy step — closeWindow still runs the
//                   dirty-check + TOPIC_BEFORE_CLOSE emit first, then calls
//                   this. Use it to opt into close-to-HIDE for tray-resident
//                   apps that keep running in the background (Mail, Calendar,
//                   Tasks, Egg, Wire, Butler, Buzz → `onClose: hide`), or for
//                   apps where × means "quit" (Amp → quitApp).
//   document      — optional object enabling system-level "Document
//                   window" chrome (file icon + chevron in the title
//                   that opens a New/Open/Rename/Move/Duplicate menu).
//                   Shape:
//                     { type, appLabel, fileIcon, draftBody, open(path) }
//                   See sdk/system/documents.js for the contract.
//                   Setting this sets the `document` + `document-icon`
//                   attributes on the yore-window (yore-window stamps the
//                   chrome) and wires the title click to openDocumentMenu.
//
// Three caching modes — pick exactly one (or none):
//
//   singleton     — boolean. One cached yore-window per `app` id.
//                   Subsequent calls short-circuit and return the
//                   cached window (skipping body + setup) as long as
//                   it's still in the DOM. When the registry's
//                   maybeQuit sweep removes the window, the next call
//                   sees isConnected=false and re-mounts cleanly. This
//                   is what makes single-window apps "just work"
//                   without per-app mountPromise/onQuit boilerplate.
//                   Use for Calc, Clock, Mail, Calendar, etc.
//   instanceKey   — string|number. Multi-window equivalent of
//                   `singleton`: cache per (app, instanceKey). Pass a
//                   stable identifier (file inode for paint/doc/notes,
//                   peer pubkey for IM windows, etc.). Calling
//                   mountWindow again with the same key returns the
//                   existing yore-window. Attach per-window state to
//                   the handle-keyed window instance registry in the setup
//                   callback so it is accessible on cache hits. Use for apps where a
//                   stable identity (file, peer) maps to a window.
//   (neither)     — Fresh yore-window every call. No caching, no
//                   deduplication. Use for apps where each Start-menu
//                   / taskbar launch should open a new window (Filer
//                   browsing a folder, Surf's openFile, future
//                   text-editor "New" actions). The registry still
//                   tracks the window in its process record; query
//                   them via `appWindows(id)` from app-registry.js for
//                   "broadcast to all open instances" flows.
//
// `singleton` and `instanceKey` share one underlying cache; passing
// `instanceKey` wins if both are set.
//
// Any window with a cache key (singleton or instanceKey) also gets its
// user-applied position + size persisted to localStorage and restored on
// the next mount — keyed off the same identity. Apps with their own
// geometry storage (Stickies persists into the VFS record so geom syncs
// across peers) opt out with `rememberGeom: false`. Non-cached windows
// (fresh-per-launch — Surf tabs) have no stable identity and are never
// persisted.
//
// Apps whose window identity drifts after mount (Filer navigates between
// folders within a single window) can override the *save* key through the
// live window handle — the geom-changed listener reads it
// dynamically and falls back to the initial cache key. Restore still uses
// `instanceKey` at mount time. This gives Finder-style semantics: the
// folder you opened gets restored; the folder you're currently viewing
// gets saved when you resize.
//   body          — Widget or () => Widget — the window body. Required.
//   setup         — optional async (win) => void. Runs once per actual
//                   mount, after the window is in the DOM. Use for
//                   event-listener wiring + initial render. With
//                   `singleton: true`, the cache short-circuit skips
//                   setup on subsequent shows — re-mounts (after a
//                   maybeQuit sweep) re-run setup on the fresh window.
//
// Returns the mounted semantic Window. Native frame/body realization stays
// inside the platform renderer boundary.

import { CELL } from "./state.ts";
import { isMobile } from "../../environment/internal/mobile.ts";
import { maximizeWindow, bindWindowFrameActions, playRevealEffect } from "../../windows.ts";
import { fxEnabled } from "../../appearance/internal/window-effects.ts";
import { bindWindowFrame } from "./index.ts";
import { hostModal, createModalHost, attachSheet } from "../../../platform/renderer/dialog-host.ts";
import { hostsEnabled, wrapWindow } from "../../../platform/compositor.ts";
import type { desktopRoot } from "../../../platform/window.ts";

import type { WidgetNode } from "../../../gui/widget-kernel.ts";
import type { Menu, Window as SemanticWindow } from "../../../gui/toolkit.ts";
import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import { desktopFontsLoaded } from "../../../platform/renderer/desktop-bootstrap.ts";
import { viewport } from "../../../platform/viewport.ts";
import {
  frameStateFor,
  registerSemanticWindow,
  semanticWindowForHandle,
  semanticWindowHandle,
} from "./semantic-window.ts";
import { drainPendingWindowReveals } from "./deferred-window-reveals.ts";
import type { DesktopWindowSystem } from "./desktop-window-system.ts";
import { setWindowCloseAction, setWindowUserClosed } from "./window-policy-state.ts";
import type { AppProcessScope } from "../../apps/internal/app-registry-types.ts";
import { WindowMountCache } from "./window-mount-cache.ts";
import type { WindowGeometryStore, WindowManifest } from "./window-mount-contract.ts";
import {
  createSemanticWindowMounts,
  type DesktopWindowComposition,
  type DesktopRootHost,
  type NormalWindowPresentationRequest,
  type SemanticWindowMounts,
} from "./semantic-window-mounts.ts";
import type { CanvasKitLoader } from "../../../platform/renderer/canvas-presentation.ts";
import {
  windowSystem as frameSystem,
  type WindowFrameTransition,
} from "../../../gui/internal/widgets/window.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";

export type { WindowGeometryStore, WindowManifest } from "./window-mount-contract.ts";

type BodyPart = WidgetNode | null | undefined;
type BodyNode = BodyPart | BodyPart[];

export interface DesktopWindowMountDependencies {
  readonly environment: UiEnvironment;
  readonly windowSystem: DesktopWindowSystem;
  readonly geometry: WindowGeometryStore;
  readonly root: DesktopRootHost;
  /** Realization still required by the existing modal/sheet/document adapter. */
  readonly browserPresentation?: {
    readonly desktopRoot: () => ReturnType<typeof desktopRoot>;
    readonly loadCanvasKit: CanvasKitLoader;
  };
}

export interface BrowserWindowMounts {
  mountExistingWindow(
    appWindow: SemanticWindow,
    manifest: WindowManifest,
    processScope: AppProcessScope | null,
  ): Promise<SemanticWindow>;
  mountWindow(
    manifest: WindowManifest,
    processScope: AppProcessScope | null,
  ): Promise<SemanticWindow>;
  getInstanceWindow(appId: string, instanceKey?: string | number | null): SemanticWindow | null;
  getSingletonWindow(appId: string): SemanticWindow | null;
  clearInstanceCache(appId: string, instanceKey?: string | number | null): void;
  getAllInstanceWindows(appId: string): SemanticWindow[];
  revealFontReadyWindows(): void;
  dispose(): void;
}

interface BrowserWindowMountState {
  readonly dependencies: DesktopWindowMountDependencies;
  readonly cache: WindowMountCache<string, SemanticWindow>;
  readonly mountedWindows: Set<SemanticWindow>;
  readonly fontReadyWindows: Map<
    SemanticWindow,
    {
      reveal: ReturnType<SemanticWindow["deferReveal"]>;
      sheet: boolean;
      onRevealed?: () => void;
    }
  >;
  normalMounts: SemanticWindowMounts | null;
  cascadeIndex: number;
  disposed: boolean;
}

function snap(v: number) {
  return Math.round(v / CELL) * CELL;
}
function cascadePosition(state: BrowserWindowMountState) {
  return sharedCascadePosition(state.cascadeIndex++);
}

// The semantic lifecycle is authoritative for ownership. The private DOM
// peer check closes the narrow MutationObserver gap after an external host
// removal but before frame.onDisconnect has disposed the semantic mount.
function isCachedWindowMounted(win: SemanticWindow): boolean {
  const frame = semanticWindowHandle(win);
  return win.lifecycle === "mounted" && (!frame || frame.isConnected());
}

function cacheKey(manifest: WindowManifest) {
  if (manifest.instanceKey != null) return `${manifest.app}:${manifest.instanceKey}`;
  if (manifest.singleton) return manifest.app;
  return null;
}

function isSpecialSurface(manifest: WindowManifest): boolean {
  return !!(manifest.modal || manifest.sheet || manifest.document);
}

// Geometry persistence is keyed off the same identity as window caching:
// any window with a stable cache key (singleton or instanceKey) gets its
// last user-applied position / size remembered across reloads. Apps with
// their own storage scheme (Stickies persists into the VFS record so
// geom syncs across peers) opt out via `rememberGeom: false`.
function persistKey(manifest: WindowManifest) {
  if (manifest.rememberGeom === false) return null;
  return cacheKey(manifest);
}

// Look up a previously-mounted semantic Window by app id and (optional)
// instanceKey, without mounting. Returns null when no entry exists,
// the mount is still pending, the semantic lifetime is disposed, or its
// temporary browser peer has disconnected. Use this when you need to check for an existing instance
// (e.g. focus-vs-reopen flows) without triggering a fresh mount.
function getInstanceWindow(
  state: BrowserWindowMountState,
  appId: string,
  instanceKey?: string | number | null,
): SemanticWindow | null {
  const key = instanceKey != null ? `${appId}:${instanceKey}` : appId;
  return state.normalMounts?.get(appId, instanceKey) ?? state.cache.get(key);
}

// Back-compat alias for surf — same as getInstanceWindow without a key.
function getSingletonWindow(state: BrowserWindowMountState, appId: string): SemanticWindow | null {
  return getInstanceWindow(state, appId);
}

// Drop the cache entry for (appId, instanceKey) without touching the
// live window. Useful for apps whose window identity can drift away
// from the cache key (Filer windows navigate between folders, so the
// initial-folder cache key can outlive its meaning). The next
// mountWindow with the same key will then mount fresh instead of
// returning the navigated-away window.
function clearInstanceCache(
  state: BrowserWindowMountState,
  appId: string,
  instanceKey?: string | number | null,
) {
  const key = instanceKey != null ? `${appId}:${instanceKey}` : appId;
  state.normalMounts?.clear(appId, instanceKey);
  state.cache.clear(key);
}

// All live semantic Windows for an app, across every instanceKey. Skips
// pending mounts and detached entries. Used by apps that need to walk
// every open instance (e.g. flushing all paint canvases on pagehide).
function getAllInstanceWindows(state: BrowserWindowMountState, appId: string): SemanticWindow[] {
  return [
    ...(state.normalMounts?.values(appId) ?? []),
    ...state.cache.values().filter((appWindow) => appWindow.app() === appId),
  ];
}

async function mountWindow(
  state: BrowserWindowMountState,
  manifest: WindowManifest,
  processScope: AppProcessScope | null,
) {
  if (state.disposed) throw new Error("Browser window mounts have been disposed");
  if (!manifest.app) {
    throw new Error(
      "mountWindow: `app` is required (drives taskbar icon, CSS @scope, and process registration)",
    );
  }
  if (processScope && processScope.appId !== manifest.app)
    throw new Error(`Window mount owner ${processScope.appId} does not match ${manifest.app}`);
  if (processScope && !processScope.current())
    throw new Error("Window mount ownership became stale");
  if (!isSpecialSurface(manifest)) {
    if (!state.normalMounts) throw new Error("Normal window mounts are not initialized");
    return state.normalMounts.mountWindow(manifest, processScope);
  }
  const key = cacheKey(manifest);
  if (key) {
    const cached = state.cache.get(key);
    if (cached) {
      if (!processScope || processScope.ownsWindow(cached)) return cached;
      state.cache.clear(key);
      cached.dispose();
    }
  }
  const create = () => doMountSpecialWindow(state, manifest, processScope);
  return key ? state.cache.mount(key, create) : state.cache.run(create);
}

export function createDesktopWindowMounts(
  dependencies: DesktopWindowMountDependencies,
): BrowserWindowMounts {
  const mountedWindows = new Set<SemanticWindow>();
  const cache = new WindowMountCache<string, SemanticWindow>(
    isCachedWindowMounted,
    (appWindow) => {
      mountedWindows.delete(appWindow);
      appWindow.dispose();
    },
    (error) => console.error("Late browser window mount cleanup failed", error),
  );
  const state: BrowserWindowMountState = {
    dependencies,
    cache,
    mountedWindows,
    fontReadyWindows: new Map(),
    normalMounts: null,
    cascadeIndex: 0,
    disposed: false,
  };
  const mobile = isMobile();
  const normalComposition: DesktopWindowComposition = {
    host: Object.freeze({
      mountWindow: async (appWindow: SemanticWindow) => {
        const mounted = await dependencies.root.mountWindow(appWindow);
        state.mountedWindows.add(appWindow);
        appWindow.own(() => {
          state.mountedWindows.delete(appWindow);
          state.fontReadyWindows.delete(appWindow);
        });
        return mounted;
      },
    }),
    admission: Object.freeze({ admitWindow: () => {} }),
    presentation: Object.freeze({
      mobile,
      completeWindowMount: (appWindow: SemanticWindow, request: NormalWindowPresentationRequest) =>
        completeBrowserNormalWindow(state, appWindow, request, mobile),
      isWindowMounted: isCachedWindowMounted,
    }),
  };
  state.normalMounts = createSemanticWindowMounts(
    normalComposition,
    dependencies.windowSystem,
    (error) => console.error("Late browser normal-window cleanup failed", error),
  );
  const mounts: BrowserWindowMounts = {
    mountWindow: (manifest, processScope) => mountWindow(state, manifest, processScope),
    // A sheet, modal or document window built in code takes the special-surface
    // path like a manifest-built one; anything else is a normal window.
    mountExistingWindow: (appWindow, manifest, processScope) =>
      isSpecialSurface(manifest)
        ? state.cache.run(() => doMountSpecialWindow(state, manifest, processScope, appWindow))
        : state.normalMounts!.mountWindow(manifest, processScope, appWindow),
    getInstanceWindow: (appId, instanceKey) => getInstanceWindow(state, appId, instanceKey),
    getSingletonWindow: (appId) => getSingletonWindow(state, appId),
    clearInstanceCache: (appId, instanceKey) => clearInstanceCache(state, appId, instanceKey),
    getAllInstanceWindows: (appId) => getAllInstanceWindows(state, appId),
    revealFontReadyWindows: () => drainPendingWindowReveals(state.fontReadyWindows),
    dispose: () => disposeBrowserWindowMounts(state),
  };
  return Object.freeze(mounts);
}

function disposeBrowserWindowMounts(state: BrowserWindowMountState): void {
  if (state.disposed) return;
  state.disposed = true;
  state.fontReadyWindows.clear();
  const failures: unknown[] = [];
  try {
    state.normalMounts?.dispose();
  } catch (error) {
    failures.push(error);
  }
  state.normalMounts = null;
  try {
    state.cache.dispose();
  } catch (error) {
    failures.push(error);
  }
  const mountedWindows = Array.from(state.mountedWindows);
  for (const appWindow of mountedWindows) {
    state.mountedWindows.delete(appWindow);
    try {
      appWindow.dispose();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(failures, "Browser window mount disposal failed");
}

/** Browser root realization only; window policy belongs to the shared mount owner. */
export function browserWindowRoot(
  environment: UiEnvironment,
  presentation: NonNullable<DesktopWindowMountDependencies["browserPresentation"]>,
): DesktopRootHost {
  return {
    async mountWindow(appWindow) {
      const { DomWidgetRenderer } = await import("../../../platform/renderer/dom-renderer.ts");
      if (environment.disposed) throw new Error("Desktop environment is disposed");
      const renderer = new DomWidgetRenderer(
        undefined,
        "broker",
        environment.services.preferences,
        presentation.loadCanvasKit,
      );
      const mounted = environment.ownMount(
        appWindow,
        widgetKernel(appWindow).mount(renderer, presentation.desktopRoot(), environment),
      );
      const frame = renderer.applicationWindow(frameSystem(appWindow).frameId());
      registerSemanticWindow(appWindow, frame);
      frame.onDisconnect(() => mounted.dispose());
      if (hostsEnabled()) wrapWindow(frame);
      return mounted;
    },
  };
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
    geometryKey: () => frame?.geomKey() ?? request.geometryKey,
    isSnapped: () => frame?.flag("snapped") ?? false,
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
    if (!frame) throw new Error("Cluster docking requires a window-frame presentation capability");
    bindClusterDrag(appWindow, frame);
  }
  if (frame) bindWindowFrame(appWindow, frame, state.dependencies.windowSystem);

  placeWindow(appWindow, request, placement);

  const onRevealed = () => playRevealEffect([appWindow]);
  if (!frame) await state.dependencies.environment.services.fonts.ready(["ui", "mono", "display"]);
  if (!current()) throw new Error("Window realization became stale");
  if (!frame || desktopFontsLoaded()) {
    frameSystem(appWindow).reveal(false);
    onRevealed();
  } else {
    state.fontReadyWindows.set(appWindow, {
      reveal: frameSystem(appWindow).deferReveal(),
      sheet: false,
      onRevealed,
    });
  }
  if (mobile) maximizeWindow(appWindow);
}

async function doMountSpecialWindow(
  state: BrowserWindowMountState,
  manifest: WindowManifest,
  processScope: AppProcessScope | null,
  // A window that already exists (a program's Form, a Window built in code):
  // its frame options were fixed when it was made, so the manifest's frame
  // switches do not apply; placement, sheet and document policy do.
  built?: SemanticWindow,
) {
  if (!isSpecialSurface(manifest))
    throw new Error("Special-surface mount cannot admit a normal application window");
  const presentation = state.dependencies.browserPresentation;
  if (!presentation)
    throw new Error("This renderer does not provide modal, sheet, or document window presentation");
  let mountedWindow: SemanticWindow | null = null;
  let releaseOwnership: (() => void) | null = null;
  let ownershipCurrent = false;
  try {
    const [windowModule, rendererModule] = await Promise.all([
      import("../../../gui/toolkit.ts"),
      import("../../../platform/renderer/dom-renderer.ts"),
    ]);
    if (state.disposed || (processScope && !processScope.current()))
      throw new Error("Window mount ownership became stale");
    const appWindow =
      built ??
      new windowModule.Window({
        frame: {
          // `name` is the window's identity attribute (NOT `title` — HTML's
          // title attribute renders as a native tooltip on every descendant).
          name: manifest.title,
          label: manifest.label,
          labelSuffix: manifest.labelSuffix,
          group: manifest.group,
          groupLead: manifest.groupLead,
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
          noCollapse: manifest.noCollapse,
          noTitlebar: manifest.noTitlebar,
          dragAnywhere: manifest.dragAnywhere,
          noActivate: manifest.noActivate,
          noTaskButton: manifest.noTaskButton,
          utility: manifest.utility,
          compact: manifest.compact,
          // Closed paper-note chrome intent (Stickies) must
          // reach the surface at CONSTRUCTION time, not via a post-mount
          // setAttribute, because the titlebar's compact/accent metrics below are
          // resolved once when the retained titlebar is built.
          paper: manifest.paper,
          sticky: manifest.sticky,
          alwaysOnTop: manifest.alwaysOnTop,
          minWidth: manifest.minWidth,
          minHeight: manifest.minHeight,
          aspectBody: manifest.aspectBody,
          // Document-window chrome (file icon + chevron in titlebar, click → menu).
          // The frame renderer stamps the titlebar shape; the click listener below
          // bridges into sdk/system/documents.js so the menu can resolve the
          // current VFS path from win.dataset.instanceKey.
          document: !!manifest.document,
          titleMenu: manifest.titleMenu,
          documentIcon: manifest.document ? manifest.document.fileIcon : undefined,
          // Mobile chrome mode is a program preference INJECTED into the frame
          // (#874 W2 — the frame no longer reads `html.mobile` itself).
          mobile: isMobile(),
          minimized: manifest.minimized,
        },
      });
    mountedWindow = appWindow;
    const rawBody = typeof manifest.body === "function" ? manifest.body() : manifest.body;
    const resolvedBody =
      rawBody && typeof (rawBody as Promise<BodyNode>).then === "function"
        ? await (rawBody as Promise<BodyNode>)
        : (rawBody as BodyNode);
    if (state.disposed || (processScope && !processScope.current()))
      throw new Error("Window mount ownership became stale");
    const appendBodyPart = (part: BodyPart): void => {
      if (part) appWindow.child(part);
    };
    if (Array.isArray(resolvedBody)) {
      for (const part of resolvedBody) appendBodyPart(part);
    } else appendBodyPart(resolvedBody);

    const modalHost = manifest.modal ? createModalHost() : null;
    const environment = state.dependencies.environment;
    const renderer = new rendererModule.DomWidgetRenderer(
      undefined,
      "broker",
      environment.services.preferences,
      presentation.loadCanvasKit,
    );
    const mounted = environment.ownMount(
      appWindow,
      widgetKernel(appWindow).mount(renderer, modalHost ?? presentation.desktopRoot(), environment),
    );
    state.mountedWindows.add(appWindow);
    const frame = renderer.applicationWindow(frameSystem(appWindow).frameId());
    // Every mounted frame has one semantic identity, including system-owned
    // windows whose caller does not use the toolkit bridge. This lets the
    // app-facing registry return semantic Window values uniformly.
    registerSemanticWindow(appWindow, frame);
    frameSystem(appWindow).configure({
      app: manifest.app,
      classNames: manifest.classNames,
      instanceKey: manifest.instanceKey,
      trayId: manifest.trayId,
      startClosed: manifest.startClosed,
      userClosed: manifest.userClosed,
    });
    setWindowUserClosed(appWindow, manifest.userClosed === true);
    setWindowCloseAction(appWindow, manifest.onClose ?? null);
    // Initial dimensions, applied as inline style (the one authoritative
    // sizing path — the frame itself has no width/height fallback). Manifest
    // fields are the preferred path —
    // when present we set inline style immediately. Without them, defer the
    // fallback to a microtask so legacy callers that set style.width
    // post-mount (the older `if (!win.style.width) ...` pattern) get
    // a chance to apply their own dimensions before we step in. Microtasks
    // flush before the next paint, so the window still has real dimensions
    // by the time it's first rendered with opacity 1.
    //
    // Skipped when:
    //   - isMobile(): the window will be auto-maximized below.
    //   - noResize:   the window is a fixed-size dialog (sign-on, dial-up,
    //                 prefs, etc.) that intentionally shrink-to-fits its
    //                 body content. Forcing 600x420 on these stretches
    //                 them past their compact card form.
    // Snap to CELL so manifest-supplied dimensions align with the same
    // grid as setWindowGeom / seedWindowSize. Without this, a cluster's
    // manifest-set lead height (unsnapped) and a sibling re-set via
    // setWindowGeom (snapped) can disagree by up to CELL/2, leaving the
    // dock topology a few pixels off-axis.
    // aspect-body windows keep their manifest size EXACTLY — their body
    // must stay an integer multiple of a fixed frame (TIC-80's 256×144),
    // and grid-rounding the height would reintroduce letterbox slivers.
    // The resize handler preserves the ratio from then on.
    const sizePlan = planInitialWindowSize(
      { ...manifest, aspectBody: manifest.aspectBody ? "exact" : undefined },
      snap,
    );
    if (sizePlan.frame) frame.setFrame(sizePlan.frame);
    let restoredSize = false;
    // Restore persisted geometry before the cascade/center fallback so the
    // empty-frame guard below sees the saved position and skips its
    // default placement. Size restore is gated on a resizable window —
    // shrink-to-fit dialogs (noResize) should always re-measure their body
    // rather than inherit a stale pixel size.
    const pKey = persistKey(manifest);
    if (pKey && !isMobile()) {
      const saved = state.dependencies.geometry.load(pKey);
      if (saved) {
        const geom: { left?: number; top?: number; width?: number; height?: number } = {};
        if (Number.isFinite(saved.left)) geom.left = saved.left;
        if (Number.isFinite(saved.top)) geom.top = saved.top;
        if (!manifest.noResize) {
          if (Number.isFinite(saved.width)) geom.width = saved.width;
          if (Number.isFinite(saved.height)) geom.height = saved.height;
        }
        frame.setFrame(geom);
        restoredSize = geom.width !== undefined || geom.height !== undefined;
      }
    }
    if (sizePlan.content && !restoredSize) {
      const content = sizePlan.content;
      const apply = () => {
        if (!state.disposed && appWindow.lifecycle === "mounted" && !isMobile())
          appWindow.setBodySize(content.width, content.height);
      };
      const size = frame.offsetSize();
      if (size.width > 0 && size.height > 0) apply();
      else {
        const stop = frame.observeSize((width, height) => {
          if (width && height) {
            stop();
            apply();
          }
        });
        appWindow.own(stop);
      }
    }
    if (sizePlan.defaultFallback && !isMobile() && !manifest.noResize) {
      queueMicrotask(() => {
        const f = frameSystem(appWindow).authoredGeometry();
        if (f.width === null && f.height === null) {
          frame.setFrame({ width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT });
          console.warn(
            `[mountWindow] "${manifest.app}/${manifest.title}" has no width/height — using ${DEFAULT_WIDTH}x${DEFAULT_HEIGHT} fallback. Pass {width, height} to the manifest.`,
          );
        }
      });
    }

    let sheetAppear: (() => Promise<void>) | undefined;
    const teardownAfterSemanticHide = (
      restore: (teardown: () => void | Promise<void>) => boolean,
      teardown: () => void | Promise<void>,
    ): (() => void | Promise<void>) => {
      const wrapped = (): void | Promise<void> => {
        const accepted: { value: WindowFrameTransition | null } = {
          value: null,
        };
        const failures: unknown[] = [];
        try {
          frameSystem(appWindow).applyFrameState({ visible: false, active: false }, (receipt) => {
            accepted.value = receipt;
          });
        } catch (error) {
          failures.push(error);
        }
        if (!accepted.value?.current() || accepted.value.state.visible) {
          if (frame.isConnected()) restore(wrapped);
          if (failures.length) throw failures[0];
          return;
        }
        try {
          frameSystem(appWindow).selectInputLead(false);
        } catch (error) {
          failures.push(error);
        }
        if (!accepted.value.current() || accepted.value.state.visible) {
          if (frame.isConnected()) restore(wrapped);
          if (failures.length === 1) throw failures[0];
          if (failures.length) throw new AggregateError(failures, "Window dismissal failed");
          return;
        }
        let cleanup: void | Promise<void>;
        try {
          cleanup = teardown();
        } catch (cleanupFailure) {
          failures.push(cleanupFailure);
          if (failures.length === 1) throw failures[0];
          throw new AggregateError(failures, "Window dismissal failed");
        }
        if (!failures.length) return cleanup;
        return Promise.resolve(cleanup).then(
          () => {
            if (failures.length === 1) throw failures[0];
            throw new AggregateError(failures, "Window dismissal failed");
          },
          (cleanupFailure) => {
            failures.push(cleanupFailure);
            throw new AggregateError(failures, "Window dismissal failed");
          },
        );
      };
      return wrapped;
    };

    if (manifest.modal) {
      // Modal: host inside a plain, fixed-position toolkit div (see
      // platform renderer's `hostModal` implementation for the full
      // mechanism — no native <dialog> is involved). The host is created
      // FIRST so the renderer realizes the frame directly in its final host.
      // Teardown and dismiss wiring stays on window policy state so the close
      // path and dialog helper can reach it.
      const host = modalHost!;
      const teardownModal = hostModal(frame, host, {
        keyboard: state.dependencies.environment.services.keyboard,
        onDismiss: () => frame.dialogDismiss(),
      });
      frame.setModalTeardown(
        teardownAfterSemanticHide(
          (teardown) => frame.restoreModalTeardown(teardown),
          teardownModal,
        ),
      );
      // Do not wrapWindow a modal. A layoutsubtree host has to live on the
      // screen canvas for hit-testing; lifting the dialog there puts it
      // under its own fullscreen backdrop. Leave the frame as live DOM in
      // `.yore-modal-host` so it paints and receives clicks above the dim.
    } else {
      // Wrap BEFORE attachSheet when permanent hosts are on — reparenting
      // mid-capture / mid-warp leaves the genie mesh and glue fighting the
      // host. (The frame used to ALSO schedule its own deferred wrap, which
      // raced this one; #874 W2 made this the only wrap site.)
      //
      // The wrap MUST happen in the same task as the mount above. Under
      // hosts the window element is forced `opacity: 1` (its alpha lives on
      // the host composite), and until it sits in its own yore-win-host it
      // is rasterized as part of `#content` at its unpositioned origin. This
      // used to be `await import(...)` — a dynamic import resolves in a task,
      // so one screen composite landed between mount and wrap and drew the
      // full window at (0,0) for a frame (the sheet-open "flicker").
      //
      // Sheets wrap like any window. Appear holds `--yore-win-alpha` at 0 so
      // `.visible` does not fade them in; the genie overlay is the reveal.
      if (hostsEnabled()) wrapWindow(frame);
      // Sheet: a non-modal window visually attached to a parent window (dim +
      // inert parent body + geometry-follow). Dismiss/teardown wiring mirrors
      // the modal path so the dialog helper handles both uniformly.
      if (manifest.sheet) {
        const parent = rendererModule.applicationWindowHandle(
          frameSystem(manifest.sheet).frameId(),
        );
        if (!parent) throw new Error("sheet parent Window is not mounted");
        const semanticParent = manifest.sheet;
        const sheetAttachment = attachSheet(frame, parent, {
          onDismiss: () => frame.dialogDismiss(),
          parentZIndex: () => frameSystem(semanticParent).authoredGeometry().zIndex ?? 0,
          genieEnabled: () => fxEnabled("genie"),
          visibleCurrent: () =>
            appWindow.lifecycle === "mounted" &&
            appWindow.isVisible() &&
            semanticWindowForHandle(frame) === appWindow,
        });
        sheetAppear = sheetAttachment.appear;
        const teardownSheet = async (): Promise<void> => {
          let receipt: WindowFrameTransition | null = null;
          let failure: unknown;
          const dismissed = await sheetAttachment.dismiss(() => {
            try {
              frameSystem(appWindow).applyFrameState(
                { visible: false, active: false },
                (accepted) => {
                  receipt = accepted;
                },
              );
              if (receipt?.current() && !receipt.state.visible)
                frameSystem(appWindow).selectInputLead(false);
            } catch (error) {
              failure = error;
            }
            return receipt
              ? { current: () => receipt?.current() ?? false, visible: receipt.state.visible }
              : null;
          });
          if (!dismissed && frame.isConnected()) frame.restoreSheetTeardown(teardownSheet);
          if (failure !== undefined) throw failure;
        };
        frame.setSheetTeardown(teardownSheet);
      }
    }

    // The semantic frame handle is the lifetime boundary for every mounted
    // window. Removing its native frame (ordinary close, modal host teardown,
    // sheet teardown, or process sweep) must dispose the retained
    // semantic Window exactly once so its body widgets, listeners, and reactive
    // effects do not outlive the frame. The shared handle observer fires only
    // after a real disconnect; temporary html-in-canvas reparenting remains
    // connected and therefore does not tear the surface down.
    frame.onDisconnect(() => {
      state.mountedWindows.delete(appWindow!);
      state.fontReadyWindows.delete(appWindow!);
      mounted.dispose();
    });

    // ── Frame policy binding (#627 / #874 W2) ──
    // The frame renderer is pure mechanics; the policy layer binds its intent/
    // gesture events and injects gesture policy here, at mount time:
    // window-actions owns the button semantics, cluster carries a grouped
    // window's dock subtree through drags, and the window-manager (bound LAST
    // so its wobble decoration releases after the cluster policy settles a
    // drop) owns z/registry/activation/clamp/snap.
    bindWindowFrameActions(appWindow);
    if (manifest.group) {
      const { bindClusterDrag } = await import("./cluster.ts");
      bindClusterDrag(appWindow, frame);
    }
    if (frame) bindWindowFrame(appWindow, frame, state.dependencies.windowSystem);

    // Document-menu click handler. The titlebar is realized synchronously during
    // mount, so the semantic title is already in the DOM by this point.
    if (manifest.document) {
      // Capture the narrowed cfg — the awaited import (and the deferred click
      // callback below) would otherwise reset TS's property narrowing.
      const docCfg = manifest.document;
      const { installDocumentWindow } = await import("../../documents.ts");
      // An owner's own close (onClose) still runs: the chrome asks about a
      // draft, then hands the close back (closeDocumentWindow finishes it).
      const ownerClose = manifest.onClose;
      installDocumentWindow(
        frame,
        docCfg,
        ownerClose ? { ownerClose: () => ownerClose(appWindow) } : {},
      );
    }

    // Register this window with the owning process record so killApp()
    // can forcibly remove it, and so the registry's auto-quit sweep
    // (maybeQuit on cluster-closed) can tear it down when no other
    // resources keep the app alive.
    //
    // The composition captures an exact process-record scope before the first
    // await. Unknown service ids deliberately resolve to null; catalog apps are
    // admitted only while that exact record still owns the launch.
    releaseOwnership = processScope?.ownWindow(appWindow) ?? null;
    ownershipCurrent = releaseOwnership !== null;
    appWindow.own(() => {
      queueMicrotask(() => {
        if (!ownershipCurrent) return;
        ownershipCurrent = false;
        try {
          releaseOwnership?.();
        } catch (error) {
          console.error("Late browser window ownership cleanup failed", error);
        }
      });
    });

    // Persist user-applied geometry. Drag/resize end announces a settle
    // through the platform handle (`onGeomSettled` — the former
    // yore-window-geom-changed CustomEvent, deleted in #874 W2); we re-read
    // the current style and write through to localStorage. Skip while
    // maximized so the working-area rect never overwrites the underlying user
    // position (unmaximizeWindow restores the pre-max rect — that's what we
    // want saved, and the next drag will save it).
    if (pKey && !isMobile()) {
      frame.onGeomSettled(() => {
        if (frameStateFor(frame).maximized || frame.flag("snapped")) return;
        // Apps with drifting identity (Filer navigating between folders)
        // can override the save key through the frame handle. Falls back to
        // the initial cache-derived key.
        const saveKey = frame.geomKey() || pKey;
        const px = frame.frame();
        const size = frame.offsetSize();
        state.dependencies.geometry.save(saveKey, {
          left: px.left,
          top: px.top,
          width: px.width || size.width,
          height: px.height || size.height,
        });
      });
    }

    // Initial placement fallback. layoutWindows() positions a few known
    // titles by name on load + resize, but lazy-mounted windows (Calculator,
    // Notes, Talk's various windows, etc.) aren't in that list. Without a
    // fallback they all stack at the top-left corner. Apply a cascade so
    // each successive new window lands offset from the last.
    //
    // Skip modals: the host centers them (the <dialog>'s margin:auto on
    // desktop, inset:0 on mobile), so an inline cascade left/top would
    // override that — on mobile the inline top beats the stylesheet inset:0.
    const placed = frameSystem(appWindow).authoredGeometry();
    // Sheets are glued to their parent (attachSheet pin). A cascade seed
    // would flash the sheet at the top-left before that pin wins.
    if (!manifest.modal && !manifest.sheet && placed.left === null && placed.top === null) {
      if (manifest.center) {
        // Centering needs the window's measured dimensions. Most center-
        // true windows mount minimized (sign-on, dial-up dialogs), so
        // they're display:none at mount and offsetWidth = 0. Wait for
        // the first non-zero size via ResizeObserver — fires once after
        // layout / before paint when the window first becomes visible,
        // so the user never sees the seed position. Disconnect on the
        // first successful center; subsequent shows keep wherever the
        // user has dragged it.
        const seed = cascadePosition(state);
        frame.setFrame({ left: seed.left, top: seed.top });
        const offSize = frame.observeSize((w, h) => {
          if (!w || !h) return;
          const screen = viewport();
          frame.setFrame({
            left: snap(Math.max(0, (screen.width - w) / 2)),
            top: snap(Math.max(0, (screen.height - h) / 2)),
          });
          offSize();
        });
      } else {
        const { left, top } = cascadePosition(state);
        frame.setFrame({ left, top });
      }
    }

    // Windows mount with .fade-in (opacity:0) and only become visible
    // when .visible is added. The boot path adds .visible to all eager
    // windows after fonts load. Post-boot mounts (Filer, lazy app
    // launches) never get that batch add — flip .visible on now if the
    // boot has already finished, otherwise leave it to the boot path.
    // Force a reflow first so the .fade-in starting state (opacity:0,
    // scale 0.98) is committed before .visible flips us to the end
    // state — otherwise the synchronous class adds get coalesced and
    // the browser skips the fade-in transition entirely. showWindowGroup
    // does the same dance for re-shown windows.
    //
    // Sheets: `.visible` is the semantic mounted flag (canGenie, pin).
    // attachSheet pins composite alpha at 0 so this class does not start
    // a fade; the genie overlay is what the user sees.
    // A sheet's arrival is its genie; everything else arrives with the fade's
    // tilt in reverse (window-actions.playRevealEffect).
    const onRevealed = manifest.sheet
      ? () => void sheetAppear?.()
      : () => playRevealEffect([appWindow]);
    if (desktopFontsLoaded()) {
      frameSystem(appWindow).reveal(!!manifest.sheet);
      onRevealed();
    } else
      state.fontReadyWindows.set(appWindow, {
        reveal: frameSystem(appWindow).deferReveal(),
        sheet: !!manifest.sheet,
        onRevealed,
      });
    // Mobile: every window opens maximized — regular apps and utility
    // dialogs alike. CE-style chrome assumes the foreground window owns
    // the screen, and floating utility popovers on a phone read as broken
    // (small, off-center, no way to dismiss without precision tapping).
    if (isMobile()) {
      maximizeWindow(appWindow);
    }
    if (typeof manifest.setup === "function") {
      await manifest.setup(appWindow);
    }
    // A titlebar menu the window was given before its frame could show one.
    const menu = appWindow.getMenu();
    if (menu && !titleMenus.has(appWindow)) setTitleMenu(appWindow, menu);
    if (state.disposed || (processScope && !processScope.current()))
      throw new Error("Window mount ownership became stale");
    return appWindow;
  } catch (error) {
    const failures: unknown[] = [error];
    try {
      if (ownershipCurrent) {
        ownershipCurrent = false;
        releaseOwnership?.();
      }
    } catch (releaseError) {
      failures.push(releaseError);
    }
    if (mountedWindow) {
      state.mountedWindows.delete(mountedWindow);
      state.fontReadyWindows.delete(mountedWindow);
      try {
        mountedWindow.dispose();
      } catch (disposeError) {
        failures.push(disposeError);
      }
    }
    if (failures.length === 1) throw error;
    throw new AggregateError(failures, "Window mount rollback failed");
  }
}

// Set (or clear) a custom raster icon for a window. Used by apps whose
// individual windows need per-window glyphs that aren't the app's
// launcher icon — Buzz IM windows use the buddy's identicon so each
// task button carries the buddy's avatar.
//
// Task-buttons (and any future window-list renderer) read this via a
// MutationObserver on the `data-icon-img` attribute, so the taskbar
// refreshes on every change. Pass null/undefined to clear.
export function setWindowIcon(win: SemanticWindow | null | undefined, imageUrl?: string | null) {
  if (!win) return;
  frameSystem(win).setIconImage(imageUrl);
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
