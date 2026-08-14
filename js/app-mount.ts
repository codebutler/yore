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
//   skin          — structural chrome variant (string, e.g. "paper" for
//                   Stickies' borderless note look). See
//                   sdk/gui/window-surface.ts's `.yore-window[skin="paper"]`
//                   paper-skin metrics/CSS (`FRAME_CSS`) + js/app-styles.js's
//                   embedded window-body sheet's shadow-adopted paper-skin
//                   scrollbar rules.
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
//                   win._modalTeardown; Esc / backdrop route to
//                   win._onDialogDismiss (set by the dialog helper). See
//                   window-manager/dialog-host.js's `hostModal`.
//   sheet         — a yore-window (the value) to attach this window to as a
//                   sheet: appended to #content, dims the parent's body
//                   (inert), and follows its geometry. Dismiss-on-parent-gone
//                   routes to win._onDialogDismiss; teardown lands on
//                   win._sheetTeardown. Mutually exclusive with `modal`.
//   layeredBase   — toolkit windows only (set by js/gui-app.ts, never by an
//                   app manifest directly): adopts `layeredBaseSheets()`
//                   (js/app-styles.js) instead of the default `appBaseSheets()`
//                   — the shared base.css/icons.css/window-body/yore-table.css
//                   wrapped in `@layer legacy-base` so sdk/gui/toolkit.ts's
//                   compiled pseudo-state classes (real :hover/:active/etc.,
//                   in style-rule.ts's named layers) can outrank base.css's
//                   unlayered rules — see js/app-styles.js's doc comment.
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
//                   See js/document-window.js for the contract.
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
//                   win._instance in the setup callback so it's
//                   accessible on cache hits. Use for apps where a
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
// folders within a single window) can override the *save* key by setting
// `win._geomKey` on the live window — the geom-changed listener reads it
// dynamically and falls back to the initial cache key. Restore still uses
// `instanceKey` at mount time. This gives Finder-style semantics: the
// folder you opened gets restored; the folder you're currently viewing
// gets saved when you resize.
//   body          — Node or () => Node — the window body. Required.
//   setup         — optional async (win) => void. Runs once per actual
//                   mount, after the window is in the DOM. Use for
//                   event-listener wiring + initial render. With
//                   `singleton: true`, the cache short-circuit skips
//                   setup on subsequent shows — re-mounts (after a
//                   maybeQuit sweep) re-run setup on the fresh window.
//
// Returns the mounted yore-window element. Apps typically capture it to call
// .setKeyHandler(...) or to query for inner elements.

import { CELL } from "./state.ts";
import { isMobile } from "./mobile.ts";
import { maximizeWindow, bindWindowFrameActions } from "./window-actions.ts";
import { bindWindowFrame } from "./window-manager/index.ts";
import { hostModal, createModalHost, attachSheet } from "./window-manager/dialog-host.ts";
import { APPS, registerWindow } from "./app-registry.ts";
import { loadGeom, saveGeom } from "./window-geom-store.ts";
import { DocumentCfg } from "./document-window.ts";
import type { WindowEl } from "./window-manager/window-el.ts";
import { windowHandle } from "../sdk/platform/window.ts";
import { El } from "../sdk/platform/dom.ts";

// The manifest shape mountWindow accepts — one field per documented option
// in the header comment above. Kept permissive (all optional except app +
// title + body come from real call sites) since legacy .js callers are
// loosely checked. `El` is accepted alongside a raw `Node` so a DOM-free
// composer (js/lib/toy-shell.ts's `buildToyShell()`) can hand its wrapper
// through opaquely — the `.raw` unwrap happens here, at the DOM boundary,
// never in the caller (#627 Phase 3 §2).
type BodyNode = Node | Node[] | El | null | undefined;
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
  noTitlebar?: boolean;
  dragAnywhere?: boolean;
  noActivate?: boolean;
  noTaskButton?: boolean;
  utility?: boolean;
  compact?: boolean;
  skin?: string;
  sticky?: boolean;
  alwaysOnTop?: boolean;
  modal?: boolean;
  sheet?: HTMLElement | null;
  layeredBase?: boolean;
  classNames?: string;
  trayId?: string;
  aspectBody?: string;
  minWidth?: number;
  minHeight?: number;
  width?: number | null;
  height?: number | null;
  center?: boolean;
  startClosed?: boolean;
  userClosed?: boolean;
  group?: string;
  groupLead?: boolean;
  dockTo?: string;
  dockSide?: "left" | "right" | "top" | "bottom";
  dockAlign?: "start" | "center" | "end";
  onClose?: (win?: unknown) => unknown;
  /** Legacy no-op — shadow isolation is mandatory now, but callers still
   *  pass the flag. Accepted so those manifests keep type-checking. */
  isolated?: boolean;
  document?: DocumentCfg | null;
  singleton?: boolean;
  instanceKey?: string | number | null;
  rememberGeom?: boolean;
  body?: BodyNode | Promise<BodyNode> | (() => BodyNode | Promise<BodyNode>);
  styles?: Array<CSSStyleSheet | Promise<CSSStyleSheet>>;
  // `never` params so any callback shape is accepted — callers type `win`
  // as their own structural window view (gui-app's CbWindow, document apps'
  // opaque handles). The mount path invokes it as (WindowEl, ShadowRoot).
  setup?: (win: never, root: never) => unknown;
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
type CacheEntry = WindowEl | Promise<WindowEl>;
const cachedWindows = new Map<string, CacheEntry>();

// A cache entry is either the live window or the still-pending mount.
function isPending(entry: CacheEntry): entry is Promise<WindowEl> {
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
export function getInstanceWindow(appId: string, instanceKey?: string | number | null) {
  const key = instanceKey != null ? `${appId}:${instanceKey}` : appId;
  const entry = cachedWindows.get(key);
  if (!entry || isPending(entry)) return null;
  return entry.isConnected ? entry : null;
}

// Back-compat alias for surf — same as getInstanceWindow without a key.
export function getSingletonWindow(appId: string) {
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
export function getAllInstanceWindows(appId: string) {
  const out: WindowEl[] = [];
  const prefix = appId + ":";
  for (const [key, entry] of cachedWindows) {
    if (key !== appId && !key.startsWith(prefix)) continue;
    if (!entry || isPending(entry)) continue;
    if (entry.isConnected) out.push(entry);
  }
  return out;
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
      if (resolved && resolved.isConnected) return resolved;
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

async function doMountWindow(manifest: WindowManifest) {
  // Dynamically imported (never a static top-level import of this .js file)
  // because window-surface.ts is a `.ts` module: a static import would pull
  // it into app-mount.js's eagerly-loaded module graph (app-mount.js is
  // statically imported from boot-session.js, itself statically imported
  // from main.js BEFORE the service worker is guaranteed to control the
  // page — see main.js's `swControlled` comment). A dynamic import here
  // only resolves once `doMountWindow` actually RUNS, which main.js now
  // gates on `swControlled` before the first window (the Log On panel) ever
  // mounts.
  const { WindowSurface } = await import("../sdk/gui/window-surface.ts");

  // Field map: manifest → WindowSurfaceOptions. Fields WindowSurfaceOptions
  // doesn't model (app, classNames, instanceKey, trayId, startClosed,
  // userClosed, onClose, width/height, group placement) are applied
  // directly onto `surface.el` below, exactly as they were applied onto the
  // raw `<yore-window>` element before this cutover.
  const surface = new WindowSurface({
    // `name` is the window's identity attribute (NOT `title` — HTML's
    // title attribute renders as a native tooltip on every descendant).
    name: manifest.title,
    label: manifest.label,
    labelSuffix: manifest.labelSuffix,
    group: manifest.group,
    groupLead: manifest.groupLead,
    minId: manifest.minId,
    dockTo: manifest.dockTo,
    dockSide: manifest.dockSide,
    dockAlign: manifest.dockAlign,
    noResize: manifest.noResize,
    resizeY: manifest.resizeY,
    noClose: manifest.noClose,
    noMinimize: manifest.noMinimize,
    noMaximize: manifest.noMaximize,
    noTitlebar: manifest.noTitlebar,
    dragAnywhere: manifest.dragAnywhere,
    noActivate: manifest.noActivate,
    noTaskButton: manifest.noTaskButton,
    utility: manifest.utility,
    compact: manifest.compact,
    // Structural skin variant (currently just "paper", Stickies) — must
    // reach the surface at CONSTRUCTION time, not via a post-mount
    // setAttribute, because the titlebar's compact/accent metrics below are
    // resolved once inline when the titlebar is built (see window-surface.ts).
    skin: manifest.skin,
    sticky: manifest.sticky,
    alwaysOnTop: manifest.alwaysOnTop,
    minWidth: manifest.minWidth,
    minHeight: manifest.minHeight,
    aspectBody: manifest.aspectBody,
    // Document-window chrome (file icon + chevron in titlebar, click → menu).
    // WindowSurface stamps the titlebar shape; the click listener below
    // bridges into js/document-window.js so the menu can resolve the
    // current VFS path from win.dataset.instanceKey.
    document: !!manifest.document,
    documentIcon: manifest.document ? manifest.document.fileIcon : undefined,
    // Mobile chrome mode is a program preference INJECTED into the frame
    // (#874 W2 — the frame no longer reads `html.mobile` itself).
    mobile: isMobile(),
    minimized: manifest.minimized,
  });
  const win = surface.el as WindowEl;

  win.setAttribute("app", manifest.app);
  // Extra CSS classes (e.g. dialog windows tag themselves 'yore-dialog' so the
  // shared dialog body/button styling + sizing applies).
  if (manifest.classNames) {
    for (const c of String(manifest.classNames).split(/\s+/)) {
      if (c) win.classList.add(c);
    }
  }
  if (manifest.instanceKey != null) {
    win.dataset.instanceKey = String(manifest.instanceKey);
  }
  if (manifest.trayId) win.dataset.trayId = manifest.trayId;
  // startClosed: mount the window populated but hidden from the taskbar
  // and as if the user had clicked X. Used by eager-mounted shells that
  // need to exist for layout/render but shouldn't show up in the
  // taskbar until the user actually launches them.
  if (manifest.startClosed) win.dataset.closed = "1";
  if (manifest.userClosed) win.dataset.userClosed = "1";
  if (typeof manifest.onClose === "function") win._closeAction = manifest.onClose;

  // Initial dimensions, applied as inline style (the one authoritative
  // sizing path — WindowSurface itself has no width/height fallback, see
  // its constructor comment). Manifest fields are the preferred path —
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
  const snapSize = manifest.aspectBody ? (v: number) => v : snap;
  if (manifest.width != null || manifest.height != null) {
    windowHandle(win).setFrame({
      ...(manifest.width != null ? { width: snapSize(manifest.width) } : {}),
      ...(manifest.height != null ? { height: snapSize(manifest.height) } : {}),
    });
  }
  // Restore persisted geometry before the cascade/center fallback so the
  // empty-frame guard below sees the saved position and skips its
  // default placement. Size restore is gated on a resizable window —
  // shrink-to-fit dialogs (noResize) should always re-measure their body
  // rather than inherit a stale pixel size.
  const pKey = persistKey(manifest);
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
      windowHandle(win).setFrame(geom);
    }
  }
  if (manifest.width == null && manifest.height == null && !isMobile() && !manifest.noResize) {
    queueMicrotask(() => {
      const f = windowHandle(win).frameStyle();
      if (!f.width && !f.height) {
        windowHandle(win).setFrame({ width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT });
        console.warn(
          `[mountWindow] "${manifest.app}/${manifest.title}" has no width/height — using ${DEFAULT_WIDTH}x${DEFAULT_HEIGHT} fallback. Pass {width, height} to the manifest.`,
        );
      }
    });
  }

  // Resolve the body before mounting the shadow root. body can be: a Node,
  // an array of Nodes, a function returning either, or a Promise of either
  // (template loaders are async). appendBodyNode queues each node until
  // `mountToContent` attaches the shadow (below), mirroring yore-window's old
  // "append light-DOM children before connect, connectedCallback wraps them
  // in <yore-body>" timing.
  const rawBody = typeof manifest.body === "function" ? manifest.body() : manifest.body;
  const resolvedBody =
    rawBody && typeof (rawBody as Promise<BodyNode>).then === "function"
      ? await (rawBody as Promise<BodyNode>)
      : (rawBody as BodyNode);
  const bodyNode = resolvedBody instanceof El ? resolvedBody.raw : resolvedBody;
  if (Array.isArray(bodyNode)) {
    for (const n of bodyNode) if (n) surface.appendBodyNode(n);
  } else if (bodyNode) {
    surface.appendBodyNode(bodyNode);
  }

  // Every window's body renders in a shadow root on yore-body; resolve its
  // adopted stylesheet set before the shadow attaches (mountToContent
  // reads `_appSheets` when it attaches the shadow, so this must land
  // before that call). The shared base (base/icons/yore-window CSS,
  // tokens/cursors inherit for free) is prepended to the app's own sheet(s)
  // from manifest.styles; an app with no styles gets just the base.
  const { resolveAppSheets } = await import("./app-styles.ts");
  surface._appSheets = await resolveAppSheets(manifest.styles, {
    layeredBase: manifest.layeredBase,
  });

  if (manifest.modal) {
    // Modal: host inside a plain, fixed-position toolkit div (see
    // window-manager/dialog-host.js's `hostModal` header for the full
    // mechanism — no native <dialog> is involved). The host is created
    // FIRST and handed to mountToContent as the shadow's final resting
    // parent, so the window's shadow root attaches directly into its real
    // home — no detached-fragment scratch mount + reparent needed (that
    // dance only existed to satisfy native <dialog>'s call-order
    // requirement around showModal(), which no longer applies). Teardown +
    // dismiss wiring lands on the window so the close path (and the dialog
    // helper) can reach it.
    const host = createModalHost();
    surface.mountToContent(host);
    win._modalTeardown = hostModal(win, host, { onDismiss: () => win._onDialogDismiss?.() });
    // Permanent html-in-canvas host for the modal window too (no-op when
    // hosts are off) — previously the frame's own deferred wrap covered
    // this path; since #874 W2 the frame mounts mechanics-only and the
    // wrap is mount policy, done here.
    try {
      const hc = await import("./html-canvas.ts");
      if (hc.hostsEnabled()) hc.wrapWindow(win);
    } catch {
      /* hosts optional */
    }
  } else {
    surface.mountToContent();
    // Wrap BEFORE attachSheet when permanent hosts are on — reparenting
    // mid-capture / mid-warp leaves the genie mesh and glue fighting the
    // host. (The frame used to ALSO schedule its own deferred wrap, which
    // raced this one; #874 W2 made this the only wrap site.)
    try {
      const hc = await import("./html-canvas.ts");
      if (hc.hostsEnabled()) hc.wrapWindow(win);
    } catch {
      /* hosts optional */
    }
    // Sheet: a non-modal window visually attached to a parent window (dim +
    // inert parent body + geometry-follow). Dismiss/teardown wiring mirrors
    // the modal path so the dialog helper handles both uniformly.
    if (manifest.sheet) {
      win._sheetTeardown = attachSheet(win, manifest.sheet, {
        onDismiss: () => win._onDialogDismiss?.(),
      });
    }
  }

  // ── Frame policy binding (#627 / #874 W2) ──
  // The WindowSurface is pure mechanics; the policy layer binds its intent/
  // gesture events and injects gesture policy here, at mount time:
  // window-actions owns the button semantics, cluster carries a grouped
  // window's dock subtree through drags, and the window-manager (bound LAST
  // so its wobble decoration releases after the cluster policy settles a
  // drop) owns z/registry/activation/clamp/snap.
  bindWindowFrameActions(surface);
  if (manifest.group) {
    const { bindClusterDrag } = await import("./window-manager/cluster.ts");
    bindClusterDrag(surface);
  }
  bindWindowFrame(surface);

  // Document-menu click handler. The titlebar is stamped synchronously in
  // WindowSurface's constructor (before mount), so .yore-title is already in
  // the DOM by this point.
  if (manifest.document) {
    // Capture the narrowed cfg — the awaited import (and the deferred click
    // callback below) would otherwise reset TS's property narrowing.
    const docCfg = manifest.document;
    const {
      installDocumentClose,
      installDocumentRename,
      installDocumentDirtyTracking,
      openDocumentMenu,
    } = await import("./document-window.ts");
    installDocumentClose(win, docCfg);
    installDocumentRename(win, docCfg);
    installDocumentDirtyTracking(win, docCfg);
    const titleEl = win.querySelector("yore-titlebar > .yore-title");
    if (titleEl) {
      // Single click → menu. Double click on the label → rename. The
      // browser fires both click events of a dblclick before dblclick
      // itself, so we defer the menu open by the dblclick window and
      // let the rename handler cancel the pending timer.
      titleEl.addEventListener("click", (e) => {
        e.stopPropagation();
        // While the label is in edit mode, the user is positioning the
        // text caret. Suppress menu interactions until rename commits.
        if (titleEl.querySelector(".yore-title-label[contenteditable]")) return;
        if (win._docClickTimer) clearTimeout(win._docClickTimer);
        win._docClickTimer = setTimeout(() => {
          win._docClickTimer = null;
          openDocumentMenu(win, docCfg, titleEl);
        }, 250);
      });
    }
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
  if (manifest.app && APPS[manifest.app]) registerWindow(manifest.app, win);

  // Persist user-applied geometry. Drag/resize end announces a settle
  // through the platform handle (`onGeomSettled` — the former
  // yore-window-geom-changed CustomEvent, deleted in #874 W2); we re-read
  // the current style and write through to localStorage. Skip while
  // maximized so the working-area rect never overwrites the underlying user
  // position (unmaximizeWindow restores the pre-max rect — that's what we
  // want saved, and the next drag will save it).
  if (pKey && !isMobile()) {
    windowHandle(win).onGeomSettled(() => {
      if (win.classList.contains("maximized") || win.classList.contains("snapped")) return;
      // Apps with drifting identity (Filer navigating between folders)
      // can override the save key by setting win._geomKey. Falls back
      // to the initial cache-derived key.
      const saveKey = win._geomKey || pKey;
      const px = windowHandle(win).frame();
      saveGeom(saveKey, {
        left: px.left,
        top: px.top,
        width: px.width || win.offsetWidth,
        height: px.height || win.offsetHeight,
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
  const placed = windowHandle(win).frameStyle();
  if (!manifest.modal && !placed.left && !placed.top) {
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
      windowHandle(win).setFrame({ left: seed.left, top: seed.top });
      const ro = new ResizeObserver(() => {
        const w = win.offsetWidth,
          h = win.offsetHeight;
        if (!w || !h) return;
        windowHandle(win).setFrame({
          left: snap(Math.max(0, (window.innerWidth - w) / 2)),
          top: snap(Math.max(0, (window.innerHeight - h) / 2)),
        });
        ro.disconnect();
      });
      ro.observe(win);
    } else {
      const { left, top } = cascadePosition();
      windowHandle(win).setFrame({ left, top });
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
  // Sheets under permanent hosts: attachSheet already disarmed `.fade-in`
  // (genie owns appear). Re-running the fade-in reflow here would put
  // opacity back to 0 for a frame if anything re-added the class — just
  // ensure `.visible` and leave the warp alone.
  const contentEl = document.getElementById("content");
  if (contentEl && contentEl.classList.contains("fonts-loaded")) {
    if (manifest.sheet && !win.classList.contains("fade-in")) {
      win.classList.add("visible");
    } else {
      void win.offsetWidth;
      win.classList.add("visible");
    }
  }
  // Mobile: every window opens maximized — regular apps and utility
  // dialogs alike. CE-style chrome assumes the foreground window owns
  // the screen, and floating utility popovers on a phone read as broken
  // (small, off-center, no way to dismiss without precision tapping).
  if (isMobile()) {
    maximizeWindow(win);
  }
  if (typeof manifest.setup === "function") {
    // Every window body is shadow-isolated, so $root is always a ShadowRoot
    // by this point (WindowSurface attaches it during mountToContent). The
    // cast mirrors WindowManifest.setup's never-param declaration.
    const setup = manifest.setup as (w: WindowEl, root: ShadowRoot) => unknown;
    await setup(win, win.$root as ShadowRoot);
  }
  return win;
}

// Set (or clear) a custom raster icon for a window. Used by apps whose
// individual windows need per-window glyphs that aren't the app's
// launcher icon — Buzz IM windows use the buddy's identicon so each
// task button carries the buddy's avatar.
//
// Task-buttons (and any future window-list renderer) read this via a
// MutationObserver on the `data-icon-img` attribute, so the taskbar
// refreshes on every change. Pass null/undefined to clear.
export function setWindowIcon(win: WindowEl | null | undefined, imageUrl?: string | null) {
  if (!win) return;
  if (imageUrl) win.dataset.iconImg = imageUrl;
  else delete win.dataset.iconImg;
}
