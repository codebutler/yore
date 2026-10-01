import { desktopEnvironment } from "../environment/internal/ui-environment.ts";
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
//   contentWidth, contentHeight — initial size stated as the BODY's content
//                   box instead of the frame. The window system measures its
//                   own chrome (titlebar + borders) and sizes the frame so the
//                   body lands on exactly these numbers, so an app that owns a
//                   fixed picture (an emulator framebuffer, a designed form's
//                   client area) never hand-adds a chrome allowance that rots
//                   when the chrome changes (compact/utility titlebars, mobile,
//                   a theme). Both axes are required together, and they are
//                   mutually exclusive with width/height. Never grid-rounded
//                   (exactness is the point — same reasoning as
//                   exactInitialSize); persisted geometry and mobile
//                   auto-maximize still win, and user resize snaps as usual.
//                   For a fixed-size picture that sits BELOW the body root,
//                   under bands the app composes itself (a play bar, a
//                   toolbar + statusbar), use Window.sizeToContent(target, w, h)
//                   at runtime instead — it measures those bands too.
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
// Returns the mounted semantic WindowHandle. Native frame/body realization stays
// inside the platform renderer boundary.

import { CELL } from "./internal/state.ts";
import { isMobile } from "../environment/internal/mobile.ts";
import { maximizeWindow, bindWindowFrameActions, playRevealEffect } from "../windows.ts";
import { fxEnabled } from "../appearance/internal/window-effects.ts";
import { bindWindowFrame } from "./internal/index.ts";
import { hostModal, createModalHost, attachSheet } from "../../platform/renderer/dialog-host.ts";
import { hostsEnabled, wrapWindow } from "../../platform/compositor.ts";
import { APPS, registerWindow } from "../apps.ts";
import { loadGeom, saveGeom } from "./internal/window-geom-store.ts";
import { planInitialWindowSize } from "./internal/window-size-plan.ts";
import type { DocumentCfg } from "../documents.ts";
import { desktopRoot, type WindowHandle } from "../../platform/window.ts";

import type { WidgetNode } from "../../gui/widget-kernel.ts";
import type { Menu, Window as SemanticWindow } from "../../gui/toolkit.ts";
import { setWindowPresenter } from "../../gui/internal/window-presenter.ts";
import { desktopFontsLoaded } from "../../platform/renderer/desktop-bootstrap.ts";
import { viewport } from "../../platform/viewport.ts";
import {
  frameStateFor,
  registerSemanticWindow,
  semanticWindowForHandle,
  semanticWindowHandle,
} from "./internal/semantic-window.ts";
import { drainPendingWindowReveals } from "./internal/deferred-window-reveals.ts";
import { windowSystem, type WindowFrameTransition } from "../../gui/internal/widgets/window.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";

const fontReadyWindows = new Map<
  SemanticWindow,
  {
    reveal: ReturnType<SemanticWindow["deferReveal"]>;
    sheet: boolean;
    onRevealed?: () => void;
  }
>();

/** Complete deferred launch reveals once desktop typography is ready. */
export function revealFontReadyWindows(): void {
  drainPendingWindowReveals(fontReadyWindows);
}

// The manifest shape mountWindow accepts — one field per documented option
// in the header comment above. Kept permissive (all optional except app +
// title + body come from real call sites) since legacy .js callers are
// loosely checked. Bodies are semantic widgets so ownership crosses the
// mount boundary without exposing or classifying native nodes.
type BodyPart = WidgetNode | null | undefined;
type BodyNode = BodyPart | BodyPart[];
export interface WindowManifest {
  app: string;
  title: string;
  label?: string;
  labelSuffix?: string;
  minId?: string;
  minimized?: boolean;
  noResize?: boolean;
  resizeY?: boolean;
  noClose?: boolean;
  noMinimize?: boolean;
  noMaximize?: boolean;
  noCollapse?: boolean;
  noTitlebar?: boolean;
  dragAnywhere?: boolean;
  noActivate?: boolean;
  noTaskButton?: boolean;
  utility?: boolean;
  compact?: boolean;
  paper?: boolean;
  sticky?: boolean;
  alwaysOnTop?: boolean;
  modal?: boolean;
  sheet?: WindowHandle | SemanticWindow | null;
  classNames?: string;
  trayId?: string;
  aspectBody?: string;
  exactInitialSize?: boolean;
  minWidth?: number | "content";
  minHeight?: number | "content";
  width?: number | null;
  height?: number | null;
  contentWidth?: number | null;
  contentHeight?: number | null;
  center?: boolean;
  startClosed?: boolean;
  userClosed?: boolean;
  group?: string;
  groupLead?: boolean;
  /** Show the close control on a subordinate cluster member. */
  independentClose?: boolean;
  /** Mobile separator rendered between stacked cluster members. */
  mobileClusterSeparator?: "subtle" | "strong";
  dockTo?: string;
  dockSide?: "left" | "right" | "top" | "bottom";
  dockAlign?: "start" | "center" | "end";
  dockFitHeight?: boolean | string;
  dockFitWidth?: boolean;
  onClose?: (win: WindowHandle) => void | Promise<void>;
  /** Legacy no-op — shadow isolation is mandatory now, but callers still
   *  pass the flag. Accepted so those manifests keep type-checking. */
  isolated?: boolean;
  document?: DocumentCfg | null;
  /** Title click opens a menu that is not the document menu. The frame paints
   *  the disclosure chevron. The click handler is installed separately
   *  (`installAuxiliaryTitleMenu`). Must be set at mount: the title pill is
   *  built once. */
  titleMenu?: boolean;
  singleton?: boolean;
  instanceKey?: string | number | null;
  rememberGeom?: boolean;
  body?: BodyNode | Promise<BodyNode> | (() => BodyNode | Promise<BodyNode>);
  /** Post-mount semantic setup. Native frame and ShadowRoot ownership stay
   *  inside the renderer; callers receive only typed window capabilities. */
  setup?: (win: WindowHandle, appWindow: SemanticWindow) => unknown;
}

// Cascade tracker for lazy-mounted windows. Each new window without an
// explicit position lands a step down-right from the previous one, so
// they don't pile up at 0,0. Wraps back near the start after a few so
// the cascade never marches off-screen. Eager apps with positions set by
// layoutWindows() override this on the next layout pass.
let cascadeIdx = 0;
const CASCADE_STEP = 30;
const CASCADE_WRAP = 8;
const CASCADE_BASE_X = 120;
const CASCADE_BASE_Y = 80;

// Fallback dimensions for windows that don't supply width/height. Apps
// SHOULD provide explicit sizes — a `position: absolute` yore-window with
// no width gets sized to `viewport - left` and visibly shrinks when
// dragged near the right edge. These defaults catch the case anyway so
// the bug never reaches the user; a console warn surfaces it to the
// author. Picked to roughly match a typical app footprint.
const DEFAULT_WIDTH = 600;
const DEFAULT_HEIGHT = 420;
function snap(v: number) {
  return Math.round(v / CELL) * CELL;
}
function cascadePosition() {
  const i = cascadeIdx++ % CASCADE_WRAP;
  return {
    left: snap(CASCADE_BASE_X + i * CASCADE_STEP),
    top: snap(CASCADE_BASE_Y + i * CASCADE_STEP),
  };
}

// Window cache, keyed by `${app}:${instanceKey}` or just `${app}` for
// singletons. Holds either the live yore-window or a pending mount
// Promise (so two concurrent mountWindow calls for the same key share
// one mount). Stale entries (yore-window removed from the DOM by
// maybeQuit's sweep) are detected via isConnected and rebuilt on
// the next call.
type CacheEntry = WindowHandle | Promise<WindowHandle>;
const cachedWindows = new Map<string, CacheEntry>();

// A cache entry is either the live window or the still-pending mount.
function isPending(entry: CacheEntry): entry is Promise<WindowHandle> {
  return typeof (entry as { then?: unknown }).then === "function";
}

function cacheKey(manifest: WindowManifest) {
  if (manifest.instanceKey != null) return `${manifest.app}:${manifest.instanceKey}`;
  if (manifest.singleton) return manifest.app;
  return null;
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

// Look up a previously-mounted yore-window by app id and (optional)
// instanceKey, without mounting. Returns null when no entry exists,
// the mount is still pending, or the window has been removed from the
// DOM. Use this when you need to check for an existing instance
// (e.g. focus-vs-reopen flows) without triggering a fresh mount.
export function getInstanceWindow(
  appId: string,
  instanceKey?: string | number | null,
): WindowHandle | null {
  const key = instanceKey != null ? `${appId}:${instanceKey}` : appId;
  const entry = cachedWindows.get(key);
  if (!entry || isPending(entry)) return null;
  return entry.isConnected() ? entry : null;
}

// Back-compat alias for surf — same as getInstanceWindow without a key.
export function getSingletonWindow(appId: string): WindowHandle | null {
  return getInstanceWindow(appId);
}

// Drop the cache entry for (appId, instanceKey) without touching the
// live window. Useful for apps whose window identity can drift away
// from the cache key (Filer windows navigate between folders, so the
// initial-folder cache key can outlive its meaning). The next
// mountWindow with the same key will then mount fresh instead of
// returning the navigated-away window.
export function clearInstanceCache(appId: string, instanceKey?: string | number | null) {
  const key = instanceKey != null ? `${appId}:${instanceKey}` : appId;
  cachedWindows.delete(key);
}

// All live yore-windows for an app, across every instanceKey. Skips
// pending mounts and detached entries. Used by apps that need to walk
// every open instance (e.g. flushing all paint canvases on pagehide).
export function getAllInstanceWindows(appId: string): SemanticWindow[] {
  const out: SemanticWindow[] = [];
  const prefix = appId + ":";
  for (const [key, entry] of cachedWindows) {
    if (key !== appId && !key.startsWith(prefix)) continue;
    if (!entry || isPending(entry)) continue;
    if (entry.isConnected()) {
      const appWindow = semanticWindowForHandle(entry);
      if (appWindow) out.push(appWindow);
    }
  }
  return out;
}

/**
 * Mount a window that already exists (a `Form` a program made, a `Window`
 * built in code) with a manifest's placement and behaviour: sheet, centre,
 * content size, close box. Its frame options were fixed when it was
 * constructed, so the manifest's frame switches do not apply. Never cached.
 */
export async function mountBuiltWindow(manifest: WindowManifest, built: SemanticWindow) {
  if (!manifest.app) throw new Error("mountBuiltWindow: `app` is required");
  return doMountWindow(manifest, built);
}

export async function mountWindow(manifest: WindowManifest) {
  if (!manifest.app) {
    throw new Error(
      "mountWindow: `app` is required (drives taskbar icon, CSS @scope, and process registration)",
    );
  }
  const key = cacheKey(manifest);
  if (key) {
    const cached = cachedWindows.get(key);
    if (cached) {
      const resolved = await cached;
      if (resolved && resolved.isConnected()) return resolved;
      cachedWindows.delete(key);
    }
    const promise = doMountWindow(manifest);
    cachedWindows.set(key, promise);
    try {
      const built = await promise;
      cachedWindows.set(key, built);
      return built;
    } catch (e) {
      cachedWindows.delete(key);
      throw e;
    }
  }
  return doMountWindow(manifest);
}

async function doMountWindow(manifest: WindowManifest, built?: SemanticWindow) {
  const [windowModule, rendererModule] = await Promise.all([
    import("../../gui/toolkit.ts"),
    import("../../platform/renderer/dom-renderer.ts"),
  ]);
  // A window built in code (`new Window()…show()`) arrives made: its frame
  // options were fixed when it was constructed.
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
        documentIcon: manifest.document ? manifest.document.fileIcon : undefined,
        titleMenu: manifest.titleMenu,
        // Mobile chrome mode is a program preference INJECTED into the frame
        // (#874 W2 — the frame no longer reads `html.mobile` itself).
        mobile: isMobile(),
        minimized: manifest.minimized,
      },
    });
  const rawBody = typeof manifest.body === "function" ? manifest.body() : manifest.body;
  const resolvedBody =
    rawBody && typeof (rawBody as Promise<BodyNode>).then === "function"
      ? await (rawBody as Promise<BodyNode>)
      : (rawBody as BodyNode);
  const appendBodyPart = (part: BodyPart): void => {
    if (part) appWindow.child(part);
  };
  if (Array.isArray(resolvedBody)) {
    for (const part of resolvedBody) appendBodyPart(part);
  } else appendBodyPart(resolvedBody);

  const modalHost = manifest.modal ? createModalHost() : null;
  const environment = desktopEnvironment();
  // Keys reach this window through the desktop environment's broker — the
  // same single capture-phase route every other root in the environment
  // uses. A "direct" renderer here would add a second dispatcher (its own
  // bubble-phase tree listener) into the same routing scope, and every key
  // the first pass did not consume would be routed twice (#1022: one Tab
  // advanced two stops). The kernel now rejects that mix at mount.
  const renderer = new rendererModule.DomWidgetRenderer(
    undefined,
    "broker",
    environment.services.preferences,
  );
  const mounted = environment.ownMount(
    appWindow,
    widgetKernel(appWindow).mount(renderer, modalHost ?? desktopRoot(), environment),
  );
  const frame = renderer.applicationWindow(windowSystem(appWindow).frameId());
  // Every mounted frame has one semantic identity, including system-owned
  // windows whose caller does not use the toolkit bridge. This lets the
  // app-facing registry return semantic Window values uniformly.
  registerSemanticWindow(appWindow, frame);
  windowSystem(appWindow).configure({
    app: manifest.app,
    classNames: manifest.classNames,
    instanceKey: manifest.instanceKey,
    trayId: manifest.trayId,
    startClosed: manifest.startClosed,
    userClosed: manifest.userClosed,
  });
  if (manifest.onClose) {
    frame.setCloseAction((win) => {
      if (win) manifest.onClose?.(win);
    });
  }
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
  // contentWidth/contentHeight state the BODY's content box instead; the
  // window system measures its own chrome (see sdk/system/windows/internal/window-size-plan.ts), so a
  // content-sized window is never grid-rounded — the exact content box is the
  // whole point, and the frame around it is whatever the measured chrome makes
  // it.
  const sizePlan = planInitialWindowSize(manifest, snap);
  if (sizePlan.frame) frame.setFrame(sizePlan.frame);
  // Restore persisted geometry before the cascade/center fallback so the
  // empty-frame guard below sees the saved position and skips its
  // default placement. Size restore is gated on a resizable window —
  // shrink-to-fit dialogs (noResize) should always re-measure their body
  // rather than inherit a stale pixel size.
  const pKey = persistKey(manifest);
  let restoredSize = false;
  if (pKey && !isMobile()) {
    const saved = loadGeom(pKey);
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
  // Content sizing runs after the persisted restore so a window the user has
  // resized keeps their size. A window that mounts hidden (minimized /
  // startClosed) has no layout yet, so `sizeBody` cannot converge — wait for
  // the first real size, which lands before the first paint the user sees.
  let remeasureContent: (() => void) | null = null;
  if (sizePlan.content && !restoredSize) {
    const content = sizePlan.content;
    const applyContentSize = () => {
      // Mobile opens every window maximized onto the working area. A content
      // measure after that replaces the maximized frame with the body's
      // intrinsic size (scummvm, wasm4, tic80).
      if (isMobile()) return;
      try {
        appWindow.setBodySize(content.width, content.height);
      } catch (error) {
        console.warn(
          `[mountWindow] "${manifest.app}/${manifest.title}" could not realize a ${content.width}x${content.height} content box`,
          error,
        );
      }
    };
    remeasureContent = applyContentSize;
    const size = frame.offsetSize();
    if (size.width > 0 && size.height > 0) applyContentSize();
    else {
      const stopObserving = frame.observeSize((w, h) => {
        if (!w || !h) return;
        stopObserving();
        applyContentSize();
      });
    }
  }
  if (sizePlan.defaultFallback && !isMobile() && !manifest.noResize) {
    queueMicrotask(() => {
      const f = windowSystem(appWindow).authoredGeometry();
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
        windowSystem(appWindow).applyFrameState({ visible: false, active: false }, (receipt) => {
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
        windowSystem(appWindow).selectInputLead(false);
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
    const teardownModal = hostModal(frame, host, { onDismiss: () => frame.dialogDismiss() });
    frame.setModalTeardown(
      teardownAfterSemanticHide((teardown) => frame.restoreModalTeardown(teardown), teardownModal),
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
      // A semantic Window resolves through the renderer's frame registry, or
      // — for a window whose frame is not the Window's own node, such as one
      // mounted by mountToolkitWindow — through the handle it was registered
      // under, as sdk/system/dialog.ts resolves a sheet's parent.
      const parent =
        manifest.sheet instanceof windowModule.Window
          ? (rendererModule.applicationWindowHandle(manifest.sheet.id) ??
            semanticWindowHandle(manifest.sheet))
          : manifest.sheet;
      if (!parent) throw new Error("sheet parent Window is not mounted");
      const semanticParent = semanticWindowForHandle(parent);
      if (!semanticParent) throw new Error("sheet parent has no semantic Window");
      const sheetAttachment = attachSheet(frame, parent, {
        onDismiss: () => frame.dialogDismiss(),
        parentZIndex: () => windowSystem(semanticParent).authoredGeometry().zIndex ?? 0,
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
            windowSystem(appWindow).applyFrameState(
              { visible: false, active: false },
              (accepted) => {
                receipt = accepted;
              },
            );
            if (receipt?.current() && !receipt.state.visible)
              windowSystem(appWindow).selectInputLead(false);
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
  frame.onDisconnect(() => mounted.dispose());

  // ── Frame policy binding (#627 / #874 W2) ──
  // The frame renderer is pure mechanics; the policy layer binds its intent/
  // gesture events and injects gesture policy here, at mount time:
  // window-actions owns the button semantics, cluster carries a grouped
  // window's dock subtree through drags, and the window-manager (bound LAST
  // so its wobble decoration releases after the cluster policy settles a
  // drop) owns z/registry/activation/clamp/snap.
  bindWindowFrameActions(appWindow, frame);
  if (manifest.group) {
    const { bindClusterDrag } = await import("./internal/cluster.ts");
    bindClusterDrag(appWindow, frame);
  }
  bindWindowFrame(appWindow, frame);

  // Document-menu click handler. The titlebar is realized synchronously during
  // mount, so the semantic title is already in the DOM by this point.
  if (manifest.document) {
    // Capture the narrowed cfg — the awaited import (and the deferred click
    // callback below) would otherwise reset TS's property narrowing.
    const docCfg = manifest.document;
    const { installDocumentWindow } = await import("../documents.ts");
    // An owner's own close (onClose) still runs: the chrome asks about a
    // draft, then hands the close back (closeDocumentWindow finishes it).
    const ownerClose = manifest.onClose;
    installDocumentWindow(frame, docCfg, ownerClose ? { ownerClose } : {});
  }

  // Register this window with the owning process record so killApp()
  // can forcibly remove it, and so the registry's auto-quit sweep
  // (maybeQuit on cluster-closed) can tear it down when no other
  // resources keep the app alive.
  //
  // Gated on APPS membership: system-service windows (Network's
  // dial-up modal, etc.) use `app: '<svc-id>'` for CSS @scope and the
  // titlebar attribute but aren't real app processes — they have no
  // entry, no onQuit(), and their tray icons aren't tracked by
  // registerTrayIcon (trayOwnerFor returns null for non-APPS).
  // Registering them anyway makes maybeQuit see an "alive=false"
  // record on first hide and yank the window mid-fade.
  if (manifest.app && APPS[manifest.app]) registerWindow(manifest.app, frame);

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
      saveGeom(saveKey, {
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
  const placed = windowSystem(appWindow).authoredGeometry();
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
      const seed = cascadePosition();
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
      const { left, top } = cascadePosition();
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
  const onRevealed = manifest.sheet ? () => void sheetAppear?.() : () => playRevealEffect([frame]);
  if (desktopFontsLoaded()) {
    windowSystem(appWindow).reveal(!!manifest.sheet);
    onRevealed();
  } else
    fontReadyWindows.set(appWindow, {
      reveal: windowSystem(appWindow).deferReveal(),
      sheet: !!manifest.sheet,
      onRevealed,
    });
  // Mobile: every window opens maximized — regular apps and utility
  // dialogs alike. CE-style chrome assumes the foreground window owns
  // the screen, and floating utility popovers on a phone read as broken
  // (small, off-center, no way to dismiss without precision tapping).
  if (isMobile()) {
    maximizeWindow(frame);
  }
  if (typeof manifest.setup === "function") {
    await manifest.setup(frame, appWindow);
  }
  // A titlebar menu the window was given before its frame could show one.
  const menu = appWindow.getMenu();
  if (menu && !titleMenus.has(appWindow)) setTitleMenu(appWindow, menu);
  // Toolkit setup styles the body (padding, borders) after the first
  // measurement. Measure again once that layout is in place. A window that
  // is still unlaid-out (minimized) keeps the observer registered above,
  // which fires after setup has already run.
  if (remeasureContent) {
    const size = frame.offsetSize();
    if (size.width > 0 && size.height > 0) remeasureContent();
  }
  return frame;
}

// Set (or clear) a custom raster icon for a window. Used by apps whose
// individual windows need per-window glyphs that aren't the app's
// launcher icon — Buzz IM windows use the buddy's identicon so each
// task button carries the buddy's avatar.
//
// Task-buttons (and any future window-list renderer) read this via a
// MutationObserver on the `data-icon-img` attribute, so the taskbar
// refreshes on every change. Pass null/undefined to clear.
export function setWindowIcon(win: WindowHandle | null | undefined, imageUrl?: string | null) {
  if (!win) return;
  win.setIconImage(imageUrl);
}

// Windows built in code (`new Window().title(…).children([…]).show()`,
// a script's `Window.new()…show()`) reach the desktop here: mounted as a
// window of the program their owner belongs to, sized by the body size set
// before `show()` (or the default), titled by what `title()` said.
setWindowPresenter({
  present(win, { owner, title, bodySize, position, sheet, center, closeRequest, menu }) {
    const app = owner?.app() ?? "system";
    void doMountWindow(
      {
        app,
        title: win.name(),
        label: title,
        ...(bodySize
          ? { contentWidth: bodySize.width, contentHeight: bodySize.height }
          : { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT }),
        ...(sheet && owner ? { sheet: owner } : {}),
        ...(center ? { center: true } : {}),
        ...(closeRequest ? { onClose: () => closeRequest() } : {}),
        ...(menu ? { titleMenu: true } : {}),
      },
      win,
    ).then(
      () => {
        // Its frame was made before it knew its title (and the title may
        // have changed while it was being mounted).
        win.title(win.getTitle());
        if (position) win.setGeometry(position);
        const current = win.getMenu();
        if (current) setTitleMenu(win, current);
      },
      (error: unknown) =>
        console.warn("[mountWindow] a window built in code failed to show:", error),
    );
  },
  titleMenu: (win, menu) => setTitleMenu(win, menu),
});

// A window's titlebar menu (`Window.menu`): the document machinery's title
// click, one installation per window.
const titleMenus = new WeakMap<SemanticWindow, () => void>();
function setTitleMenu(win: SemanticWindow, menu: Menu | null): void {
  titleMenus.get(win)?.();
  titleMenus.delete(win);
  if (!menu) return;
  void import("../documents.ts").then(({ installAuxiliaryTitleMenu }) => {
    if (win.getMenu() !== menu) return;
    titleMenus.set(win, installAuxiliaryTitleMenu(win, menu));
  });
}
