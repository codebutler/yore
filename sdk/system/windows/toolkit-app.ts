// gui-app.ts — mount an sdk/gui toolkit view inside a pc yore-window.
//
// Bridges app-mount / window-actions / app-registry to the toolkit's semantic
// Window, so a toolkit app only wires its own view and intents
// instead of repeating the mount/chrome/show/hide glue. This file is the ONE
// place the toolkit meets pc's DOM-bound window machinery; toolkit apps
// themselves stay DOM-free (the no-DOM gate, tsconfig.nodom.json).

import { mountBuiltWindow, mountWindow, type WindowManifest } from "./mount.ts";
import type { DocumentCfg } from "../documents.ts";
import {
  showWindowGroup,
  hideWindowGroup,
  destroyWindowGroup,
  hideSingleWindow,
  showSingleWindow,
  TOPIC_BEFORE_CLOSE,
} from "../windows.ts";
import { on as busOn, emit as busEmit } from "../bus.ts";
import { appWindows } from "../apps.ts";
import { activateWindow, frontmostWindow } from "./internal/index.ts";
import { floatOwnerFollow } from "./internal/float-owner-follow.ts";
import type { Window } from "../../gui/toolkit.ts";
import { setDockFloatHost, type DockFloatHost } from "../../gui/internal/dock-float-host.ts";
import { effect, untrack } from "../../std/signal.ts";
import type { Dispose } from "../../gui/widget-kernel.ts";
import { windowAt, windowHandle, type WindowHandle } from "../../platform/window.ts";
import { semanticWindowHandle, semanticWindowForHandle } from "./internal/semantic-window.ts";
import { clearWindowInstances } from "./internal/window-instance.ts";
import { browserPersistentValueStore } from "../../platform/renderer/browser-persistent-storage.ts";
import { setPersistentValueStore } from "../../platform/renderer/persistent-storage.ts";
import { windowSystem } from "../../gui/internal/widgets/window.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
// No OS-chrome custom-element registrations remain here: every toolkit widget
// now renders plain elements with absorbed styling. Sidebar/Tabs/Tree/
// EmptyState's custom elements are DELETED (Phase 2a), ShareStatus's is DELETED
// (Phase 2c), DataTable renders ordinary retained Table widgets (Phase 2d —
// <yore-table> is retired), and Toolbar/ToolButton/MenuButton/Select stay registered
// elsewhere (app-mount.js/main.js) for the legacy/driver consumers that still
// construct them directly (Phase 2b) — so this bridge imports none of them.

type CbWindow = WindowHandle;

setPersistentValueStore(browserPersistentValueStore());

export interface ToolkitWindowOpts {
  app: string;
  title: string;
  label?: string;
  singleton?: boolean;
  minimized?: boolean;
  noResize?: boolean;
  noMaximize?: boolean;
  noMinimize?: boolean;
  /** Compact-titlebar utility window (settings panels etc.). */
  utility?: boolean;
  /** Sticky z-band companion (Butler): stays above ordinary windows. */
  alwaysOnTop?: boolean;
  /** Omit the taskbar button (tray-resident companions like Butler). */
  noTaskButton?: boolean;
  /** Title click opens a menu that is not the document menu. Paints the
   *  disclosure chevron. Pair with `installAuxiliaryTitleMenu`. */
  titleMenu?: boolean;
  /** Tray icon id this window's minimize animation flies toward (tray-resident
   *  apps that still allow minimize, e.g. Egg). Passed through to mountWindow. */
  trayId?: string;
  /** Center the window on first mount. */
  center?: boolean;
  /** Lock the window body to a fixed aspect ratio (e.g. "1/1" for WASM-4's
   *  square 160×160 console) — passed straight through to mountWindow. */
  aspectBody?: string;
  /** Preserve the manifest's exact initial dimensions without locking later
   *  user resizes to an aspect ratio. */
  exactInitialSize?: boolean;
  width?: number;
  height?: number;
  /** Initial size stated as the BODY's content box — the window system measures
   *  its own chrome. Both axes required together; mutually exclusive with
   *  width/height. See the contentWidth note atop sdk/system/windows/mount.ts. */
  contentWidth?: number;
  contentHeight?: number;
  minWidth?: number | "content";
  minHeight?: number | "content";
  // Tray-resident apps: the × hides the window (keeping services alive) rather
  // than quitting. The toolkit app supplies no DOM — gui-app wires it.
  hideOnClose?: boolean;
}

// Per-app lifecycle hooks, each receiving the per-window value `build` returned.
export interface ToolkitAppHooks<T> {
  onShow?: (value: T) => void | Promise<void>;
  /** Runs when the app's windows hide (minimize-style hide, not close) — for
   *  memory strategies like parking a huge grid while invisible. */
  onHide?: (value: T) => void;
  /** Runs when ONE window is closed, just before its teardown — for per-window
   *  resources that must not outlive it (an emulator instance, a worker, an
   *  observer). `onQuit` cannot cover this: it iterates the app's LIVE windows,
   *  and a closed window is already detached and unregistered by the time
   *  `maybeQuit` calls it, so its value would never be visited. Multi-instance
   *  apps that own something heavy per window want this one. Called at most
   *  once per window; pair it with an idempotent teardown, since `onQuit` may
   *  also fire for windows still live at app shutdown. */
  onClose?: (value: T) => void;
  onQuit?: (value: T) => void;
}

// A windowed toolkit app. `build(window)` runs once per opened window and
// returns that window's per-instance value (engine, view, …).
// `active()` returns the value of the app's most-recently-focused window, so
// callers (scripting) reach the right instance without touching the DOM.
// `hooks.onShow` runs after each show (load data, focus); `hooks.onQuit` runs
// per live window when the registry tears the app down.
export function toolkitApp<T>(
  opts: ToolkitWindowOpts,
  build: (appWindow: Window) => T,
  hooks: ToolkitAppHooks<T> = {},
) {
  // Keyed by the semantic window; weak so a closed window's value is GC'd.
  const instances = new WeakMap<Window, T>();
  // Each build runs inside one content generation of its window, so the
  // dev-loop hot rebuild can discard this build's widgets/bindings and build
  // the next module's view into the same live window (see `development`).
  const generations = new WeakMap<Window, Dispose>();

  function adopt(appWindow: Window) {
    generations.set(appWindow, widgetKernel(appWindow).beginContentGeneration());
    const value = build(appWindow);
    instances.set(appWindow, value);
    // onWindowClose wires once per window for its whole life, so the callback
    // reads the window's CURRENT close hook: after a hot rebuild that is the
    // new module's hooks.onClose over the new value, not this closure's.
    windowCloseHooks.set(appWindow, () => {
      const current = instances.get(appWindow);
      if (current !== undefined) hooks.onClose?.(current);
    });
    if (hooks.onClose) onWindowClose(appWindow, () => windowCloseHooks.get(appWindow)?.());
    if (opts.hideOnClose) windowHideHooks.set(appWindow, hide);
  }

  async function show() {
    const nativeWindow = await mountWindow({
      ...opts,
      // mountWindow's onClose is captured at the first mount for the life of a
      // singleton window, so a tray app's × routes through the per-window map
      // (like the close hook) and reaches the hot-rebuilt module's `hide`.
      onClose: opts.hideOnClose
        ? (closing: CbWindow) => {
            const appWindow = semanticWindowForHandle(closing);
            (appWindow && windowHideHooks.get(appWindow))?.();
          }
        : undefined,
      setup(_win: CbWindow, appWindow: Window) {
        adopt(appWindow);
      },
    });
    const win = semanticWindowForHandle(nativeWindow);
    if (!win) throw new Error("mounted toolkit window has no semantic identity");
    showWindowGroup(win);
    const value = instances.get(win);
    if (value !== undefined) await hooks.onShow?.(value);
  }
  function hide() {
    for (const w of appWindows(opts.app)) {
      const value = instances.get(w);
      if (value !== undefined) hooks.onHide?.(value);
      hideWindowGroup(w);
    }
  }
  function isVisible() {
    return appWindows(opts.app).some((w) => !windowSystem(w).frameState().minimized);
  }
  function active(): T | undefined {
    const w = frontmostWindow(opts.app);
    const semantic = w ? semanticWindowForHandle(windowHandle(w)) : null;
    return semantic ? instances.get(semantic) : undefined;
  }
  function onQuit() {
    if (!hooks.onQuit) return;
    for (const w of appWindows(opts.app)) {
      const value = instances.get(w);
      if (value !== undefined) hooks.onQuit(value);
    }
  }
  // Dev-loop hot rebuild seam, consumed only by app-registry's
  // replaceAppModuleForDevelopment: the OLD instance releases each live
  // window (its onQuit + the content generation), the NEW instance adopts it
  // (fresh build into the same frame, then onShow if it is showing). The
  // registry record — and every store/timer registered against it — stays.
  const development: ToolkitAppDevelopment = {
    get instance() {
      return instance;
    },
    owns: (appWindow) => instances.has(appWindow),
    release(appWindow) {
      const value = instances.get(appWindow);
      if (value !== undefined) hooks.onQuit?.(value);
      instances.delete(appWindow);
      windowCloseHooks.delete(appWindow);
      windowHideHooks.delete(appWindow);
      generations.get(appWindow)?.();
      generations.delete(appWindow);
    },
    async adopt(appWindow) {
      adopt(appWindow);
      const value = instances.get(appWindow);
      // Same as show(): onShow runs whether or not the window is currently
      // minimized — a restore goes through the window manager, not show(),
      // so this is the one chance the new build gets to load/start.
      if (value !== undefined) await hooks.onShow?.(value);
    },
  };
  const instance = { show, hide, isVisible, active, onQuit, development };
  return instance;
}

/** The per-window rebuild contract toolkitApp publishes for the dev loop. */
export interface ToolkitAppDevelopment {
  /** The exact object toolkitApp returned. An app that wraps it (`{ ...app,
   *  onQuit() {…} }` to tear down an engine, claim an emulator slot in
   *  `show()`, …) exposes a different object, and its wrapper lifecycle is
   *  not part of this seam — the registry compares and falls back. */
  readonly instance: object;
  owns(appWindow: Window): boolean;
  release(appWindow: Window): void;
  adopt(appWindow: Window): Promise<void>;
}

// The close hook currently in force for a toolkitApp window. Module-level so
// a hot-rebuilt window's once-per-window close subscription (onWindowClose)
// can find the hook the CURRENT module installed.
const windowCloseHooks = new WeakMap<Window, () => void>();
// Same shape for a tray-resident app's × (`hideOnClose`): mountWindow captures
// its onClose once, so the current module's `hide` is looked up per window.
const windowHideHooks = new WeakMap<Window, () => void>();

// ── Instance-keyed multi-window bridge (Stickies' shape) ──
//
// toolkitApp above assumes ONE cached window per app (singleton). Some
// toolkit apps need pc's OTHER caching mode — one cached window per
// (app, instanceKey) — with per-window DOM lifecycle (geometry
// persistence, custom chrome CSS, a close-confirmation flow) too
// bespoke to generalize into toolkitApp itself. mountToolkitInstanceWindow
// is the minimal seam for that shape: it wraps ONE mountWindow call (any
// instanceKey-bearing options — sticky/noTaskButton/onClose/rememberGeom/
// styles/etc. all pass through) and runs `build(chrome)` against the
// toolkit mount point, exactly like toolkitApp's body callback.
//
// mountWindow's instanceKey cache runs `setup` (and therefore `build`)
// only on the FIRST mount for a given key — a cache hit returns the
// existing window without rebuilding. So the built value is remembered
// per window element (instanceValues, shared across every app using this
// bridge — keyed by the unique win, never collides) and replayed on a
// cache hit instead of re-running `build`.
//
// Returns `{ win, value }` — the value for app code and the typed semantic
// window-policy handle. No native frame crosses this boundary.
// Per-instance values key off the same interned semantic handle returned to
// callers, so cache hits retain identity without exposing the native frame.
const instanceValues = new WeakMap<Window, unknown>();
// One content generation per instance window (see toolkitApp's `generations`).
const instanceGenerations = new WeakMap<Window, Dispose>();
// Windows the dev-loop hot rebuild has released: the next mount cache hit for
// them re-runs `build` into the same frame instead of replaying the old value.
const rebuildPending = new WeakSet<Window>();
// Resolves once the pending rebuild above has run, so the registry can report
// the swap only after the new view is actually in the frame (an app's
// `openFile` is fire-and-forget; two rapid saves must not race the second
// rebuild against the first's mount).
const rebuildSettled = new WeakMap<Window, { promise: Promise<void>; resolve: () => void }>();

export interface ToolkitInstanceWindowOpts {
  app: string;
  instanceKey: string | number;
  title: string;
  label?: string;
  width?: number;
  height?: number;
  minWidth?: number | "content";
  minHeight?: number | "content";
  minimized?: boolean;
  noResize?: boolean;
  noMaximize?: boolean;
  noMinimize?: boolean;
  noTaskButton?: boolean;
  sticky?: boolean;
  /** Use the closed paper-note chrome for Stickies. This reaches the semantic
   *  Window at construction time because it changes the retained titlebar. */
  paper?: boolean;
  rememberGeom?: boolean;
  /** Override the × button (mountWindow's `onClose`) — e.g. Stickies
   *  routes it through a delete-confirmation flow instead of destroying
   *  the window outright. */
  onClose?: (win: Window) => void | Promise<void>;
  /** File-backed document editors (Text, Page, Sheet, Paint) opt into the
   *  shared document-window chrome + lifecycle (titlebar menu, drafts,
   *  promotion, recents, rename-follow, close prompts). Passed straight to
   *  `mountWindow` (app-mount.js wires the chrome from it — see
   *  `.claude/rules/document-windows.md`). */
  document?: DocumentCfg;
  /** Isolated-window flag passed through to mountWindow (document editors
   *  always isolate). */
  isolated?: boolean;
}

export async function mountToolkitInstanceWindow<T>(
  opts: ToolkitInstanceWindowOpts,
  build: (appWindow: Window) => T,
): Promise<{ win: Window; value: T }> {
  const manifest: WindowManifest = {
    ...opts,
    onClose: opts.onClose
      ? (nativeWindow) => {
          const appWindow = semanticWindowForHandle(nativeWindow);
          if (appWindow) return opts.onClose?.(appWindow);
        }
      : undefined,
    setup(_win: CbWindow, appWindow: Window) {
      instanceGenerations.set(appWindow, widgetKernel(appWindow).beginContentGeneration());
      instanceValues.set(appWindow, build(appWindow));
    },
  };
  const win = await mountWindow(manifest);
  const appWindow = semanticWindowForHandle(win);
  if (!appWindow) throw new Error("mounted toolkit window has no semantic identity");
  if (rebuildPending.has(appWindow)) {
    // A cache hit on a window the dev loop released: build the NEW module's
    // view into the same frame (the old generation was disposed on release).
    rebuildPending.delete(appWindow);
    instanceGenerations.set(appWindow, widgetKernel(appWindow).beginContentGeneration());
    instanceValues.set(appWindow, build(appWindow));
    // The document chrome (titlebar menu, close policy, rename) was installed
    // by the FIRST mount with the old module's cfg; point it at the new one.
    if (opts.document) {
      const { installDocumentWindow } = await import("../documents.ts");
      installDocumentWindow(win, opts.document);
    }
    const settled = rebuildSettled.get(appWindow);
    rebuildSettled.delete(appWindow);
    settled?.resolve();
  }
  return {
    win: appWindow,
    value: instanceValues.get(appWindow) as T,
  };
}

/**
 * Dev-loop hot rebuild for an instance window (consumed by app-registry's
 * replaceAppModuleForDevelopment): run the window's close hook — the app's
 * per-window teardown (flush, unfollow, stop share) — without closing the
 * frame, dispose the content generation, drop the app's per-window records,
 * and mark the window so the new module's next mount for the same
 * instanceKey rebuilds into it. The caller then re-opens the window through
 * the new module's own open verb (`openFile`), which is what makes the
 * registry's "does not retain the arguments that opened each window"
 * limitation moot for document windows: the document path IS the argument.
 */
export function releaseInstanceWindowForDevelopment(appWindow: Window): void {
  // Run the window's close-time teardown exactly as closeWindow would, without
  // closing the frame: the editors register flush / unfollow / share-stop
  // through onAppWindowClose (a TOPIC_BEFORE_CLOSE subscription filtered by
  // app), and onWindowClose's per-window hook rides the same signal.
  const handle = semanticWindowHandle(appWindow);
  if (handle) busEmit(TOPIC_BEFORE_CLOSE, handle);
  instanceGenerations.get(appWindow)?.();
  instanceGenerations.delete(appWindow);
  instanceValues.delete(appWindow);
  clearWindowInstances(appWindow);
  rebuildPending.add(appWindow);
  let resolve = () => {};
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  rebuildSettled.set(appWindow, { promise, resolve });
}

/** Whether `mountToolkitInstanceWindow` built this window (and so can rebuild
 *  it in place). Scribe mounts `instanceKey` + `document` windows through the
 *  ad-hoc seam instead, which keeps no per-window build to replay. */
export function isInstanceWindow(appWindow: Window): boolean {
  return instanceValues.has(appWindow);
}

/** Resolves when a window released by `releaseInstanceWindowForDevelopment`
 *  has been rebuilt by the new module's mount (immediately if none is pending). */
export function instanceWindowRebuilt(appWindow: Window): Promise<void> {
  return rebuildSettled.get(appWindow)?.promise ?? Promise.resolve();
}

// A filtered, fire-once, idempotent wrapper over TOPIC_BEFORE_CLOSE. Apps with
// lifecycle toolkitApp doesn't cover (custom mountWindow calls — archiver,
// machines, scribe, filer) otherwise hand-roll the exact same shape: subscribe
// to the bus-wide close event, filter to THIS window, self-unsubscribe once it
// fires. `onWindowClose(win, fn)` wires it once — a second call for the SAME win
// is a no-op (WeakSet-tracked), so a cache-hit re-open of an instanceKey/
// singleton window never double-subscribes — and `fn` runs at most once, right
// before that window's teardown proceeds (TOPIC_BEFORE_CLOSE only fires when the
// close wasn't cancelled, so a dismissed close-confirmation never triggers `fn`).
//
// The callback receives the same typed window identity supplied by the caller.
// Native frame lookup stays inside the platform/window-manager boundary.
const closeWired = new WeakMap<Window, { off: () => void; fn: (win: Window) => void }>();

export function onWindowClose(win: Window, fn: (win: Window) => void): void {
  if (closeWired.has(win)) return;
  const target = semanticWindowHandle(win);
  if (!target) throw new Error("onWindowClose: window is not mounted");
  const off = busOn(TOPIC_BEFORE_CLOSE, (closingWin: unknown) => {
    if (windowAt(closingWin) !== target) return;
    off();
    closeWired.delete(win);
    fn(win);
  });
  closeWired.set(win, { off, fn });
}

/** Subscribe to semantic close events for every mounted window of one app. */
export function onAppWindowClose(app: string, fn: (win: Window) => void): () => void {
  return busOn(TOPIC_BEFORE_CLOSE, (closingWin: unknown) => {
    const handle = windowAt(closingWin);
    const semantic = handle ? semanticWindowForHandle(handle) : null;
    if (semantic?.app() === app) fn(semantic);
  });
}

/** The most recently focused semantic window for an app, including minimized windows. */
export function frontmostAppWindow(app: string): Window | null {
  const handle = frontmostWindow(app);
  return handle ? semanticWindowForHandle(handle) : null;
}

// A generic semantic-window mount for AD-HOC / sheet / secondary
// windows that neither toolkitApp's singleton path nor mountToolkitInstanceWindow's
// instanceKey path cover — e.g. Machines' "New Virtual Machine" gallery sheet
// (mountWindow's `sheet` option, no instanceKey) and Scribe's per-window editor+
// REPL panes. This factors their common setup into one call. `manifest` is
// passed straight to mountWindow (any option works) minus body/setup, which
// this owns; `build(window)` runs against the mounted semantic root. Unlike
// mountToolkitInstanceWindow it does NOT remember `build`'s value across a cache
// hit — use that one when the built value must survive caching. Returns
// `{ win, value }` returns the semantic window identity plus the built value.
export interface ToolkitAdHocWindowOpts {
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
  sheet?: Window | null;
  trayId?: string;
  aspectBody?: string;
  exactInitialSize?: boolean;
  minWidth?: number | "content";
  minHeight?: number | "content";
  width?: number | null;
  height?: number | null;
  /** Initial size stated as the BODY's content box — see ToolkitWindowOpts. */
  contentWidth?: number | null;
  contentHeight?: number | null;
  center?: boolean;
  startClosed?: boolean;
  userClosed?: boolean;
  group?: string;
  groupLead?: boolean;
  independentClose?: boolean;
  mobileClusterSeparator?: "subtle" | "strong";
  dockTo?: string;
  dockSide?: "left" | "right" | "top" | "bottom";
  dockAlign?: "start" | "center" | "end";
  dockFitHeight?: boolean | string;
  dockFitWidth?: boolean;
  onClose?: (win: Window) => void | Promise<void>;
  isolated?: boolean;
  document?: DocumentCfg | null;
  /** Title click opens a menu that is not the document menu. Paints the
   *  disclosure chevron. Pair with `installAuxiliaryTitleMenu`. */
  titleMenu?: boolean;
  singleton?: boolean;
  instanceKey?: string | number | null;
  rememberGeom?: boolean;
}

export async function mountToolkitWindow<T>(
  manifest: ToolkitAdHocWindowOpts,
  build: (appWindow: Window) => T,
): Promise<{ win: Window; value: T | undefined }> {
  let value: T | undefined;
  const windowManifest: WindowManifest = {
    ...manifest,
    onClose: manifest.onClose
      ? (nativeWindow) => {
          const appWindow = semanticWindowForHandle(nativeWindow);
          if (appWindow) return manifest.onClose?.(appWindow);
        }
      : undefined,
    setup(_nativeWindow: CbWindow, appWindow: Window) {
      value = build(appWindow);
    },
  };
  const win = await mountWindow(windowManifest);
  const appWindow = semanticWindowForHandle(win);
  if (!appWindow) throw new Error("mounted toolkit window has no semantic identity");
  return { win: appWindow, value };
}

/**
 * Put a window that already exists (a `Form` the program made) on the
 * desktop with a manifest's placement: a sheet on another window, centred,
 * its content size, what its close box does. Its frame switches were fixed
 * when it was made. Resolves once it is mounted.
 */
export async function presentToolkitWindow(
  win: Window,
  manifest: ToolkitAdHocWindowOpts,
): Promise<void> {
  await mountBuiltWindow(
    {
      ...manifest,
      onClose: manifest.onClose
        ? (nativeWindow) => {
            const appWindow = semanticWindowForHandle(nativeWindow);
            if (appWindow) return manifest.onClose?.(appWindow);
          }
        : undefined,
    },
    win,
  );
}

// ── Floating dock panels (DockLayout D2) ──
//
// A DockLayout floats a panel by asking its shell for a tool window;
// `sdk/gui` cannot mount one itself. This is that shell: a compact utility
// window (no taskbar button, no minimize or maximize) of the owner's app,
// OWNED by the DockLayout's window through typed window ownership — so the
// window manager keeps it stacked above the owner — hidden while the owner is
// minimized, hidden, or on another desktop, and destroyed when the owner
// closes. The DockLayout fills the window with the panel's live content and
// owns everything about its arrangement; this seam knows nothing about which
// app or panel it is hosting. It is installed below as the desktop's float
// host, which a DockLayout with `floating()` uses.

const floatTeardown = new WeakMap<Window, () => void>();
let floatSerial = 0;

export const floatDockPanel: DockFloatHost = {
  async open(request) {
    const { owner, rect } = request;
    const { win } = await mountToolkitWindow(
      {
        app: owner.app() ?? "dock",
        // The frame name must be unique per app; the visible label is the panel's.
        title: `dock-float:${request.panel}:${++floatSerial}`,
        label: request.title,
        utility: true,
        noMinimize: true,
        noMaximize: true,
        noTaskButton: true,
        minimized: true,
        isolated: true,
        width: rect.width,
        height: rect.height,
        minWidth: 120,
        minHeight: 80,
        onClose: () => request.onClose(),
      },
      (tool) => tool,
    );
    win.owner(owner);
    win.setGeometry({ left: rect.x, top: rect.y, width: rect.width, height: rect.height });

    const ownerHandle = semanticWindowHandle(owner);
    const focus = request.focus !== false;
    let first = true;
    const stopFollowing = effect(() => {
      const away = owner.isSuspended();
      untrack(() => {
        if (win.lifecycle !== "mounted") return;
        const action = floatOwnerFollow(first, away, focus);
        if (action === "hide") hideSingleWindow(win);
        else if (action === "show" || action === "show-and-restore-owner") {
          showSingleWindow(win);
          // Restoring a saved float, and coming back with the owner, must not
          // leave the tool window active. Raising the owner keeps the window
          // it owns above it.
          if (action === "show-and-restore-owner" && ownerHandle) activateWindow(ownerHandle);
        }
        first = false;
      });
    });
    const stopOwnerClose = busOn(TOPIC_BEFORE_CLOSE, (closing: unknown) => {
      if (!(ownerHandle && windowAt(closing) === ownerHandle)) return;
      // Owner teardown destroys this window without going through the
      // DockLayout's float close. Drop the shell first so the close action
      // cannot dock the panel and persist that.
      request.onOwnerClose?.();
      floatDockPanel.close(win);
    });
    floatTeardown.set(win, () => {
      stopFollowing();
      stopOwnerClose();
    });
    return win;
  },
  close(win) {
    const teardown = floatTeardown.get(win);
    if (!teardown) return;
    floatTeardown.delete(win);
    teardown();
    // A later closeWindow must not run the float's dock-on-close action.
    semanticWindowHandle(win)?.setCloseAction(null);
    if (win.lifecycle === "mounted") destroyWindowGroup(win);
  },
};
setDockFloatHost(floatDockPanel);
