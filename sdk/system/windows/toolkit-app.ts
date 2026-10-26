// gui-app.ts — mount an sdk/gui toolkit view inside a pc yore-window.
//
// Transitional browser bridge for bespoke instance/document/sheet windows.
// The ordinary toolkitApp lifecycle is renderer-neutral in toolkit-app.ts;
// these remaining helpers still adapt browser-only window mechanics.

import { desktopWindowSystem } from "./internal/desktop-window-binding.ts";
import type { WindowManifest } from "./internal/browser-window-mounts.ts";
import type { DocumentCfg } from "../documents.ts";
import {
  closeWindow,
  destroyWindowGroup,
  hideSingleWindow,
  showSingleWindow,
  TOPIC_BEFORE_CLOSE,
} from "../windows.ts";
import { on as busOn, emit as busEmit } from "../bus.ts";
import { captureProcessScope } from "../apps.ts";
import { setWindowCloseAction } from "./internal/window-policy-state.ts";
import { floatOwnerFollow } from "./internal/float-owner-follow.ts";
import type { Window } from "../../gui/toolkit.ts";
import type {
  DocumentLayout,
  DocumentLayoutTab,
  DocumentTearOffRequest,
} from "../../gui/document-layout.ts";
import { setDockFloatHost, type DockFloatHost } from "../../gui/internal/dock-float-host.ts";
import {
  setToolbarCustomizeHost,
  type ToolbarCustomizeHost,
} from "../../gui/internal/toolbar-customize-host.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
import { effect, untrack, type ReadSignal } from "../../std/signal.ts";
import type { Dispose } from "../../gui/widget-kernel.ts";
import { clearWindowInstances } from "./internal/window-instance.ts";
import { createLazyWindowMountBridge } from "./internal/window-mount-bridge.ts";
// No OS-chrome custom-element registrations remain here: every toolkit widget
// now renders plain elements with absorbed styling. Sidebar/Tabs/Tree/
// EmptyState's custom elements are DELETED (Phase 2a), ShareStatus's is DELETED
// (Phase 2c), DataTable renders ordinary retained Table widgets (Phase 2d —
// <yore-table> is retired), and Toolbar/ToolButton/MenuButton/Select stay registered
// elsewhere (app-mount.js/main.js) for the legacy/driver consumers that still
// construct them directly (Phase 2b) — so this bridge imports none of them.

const mountWindow = createLazyWindowMountBridge(captureProcessScope, () => import("./mount.ts"));

export { toolkitApp } from "./internal/toolkit-app.ts";
export type {
  ToolkitAppDevelopment,
  ToolkitAppHooks,
  ToolkitWindowOpts,
} from "./internal/toolkit-app.ts";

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
  center?: boolean;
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
    onClose: opts.onClose,
    setup(appWindow) {
      instanceGenerations.set(appWindow, widgetKernel(appWindow).beginContentGeneration());
      instanceValues.set(appWindow, build(appWindow));
    },
  };
  const appWindow = await mountWindow(manifest);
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
      installDocumentWindow(appWindow, opts.document);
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
  busEmit(TOPIC_BEFORE_CLOSE, appWindow);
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
  if (win.lifecycle !== "mounted") throw new Error("onWindowClose: window is not mounted");
  const off = busOn(TOPIC_BEFORE_CLOSE, (closingWin: unknown) => {
    if (closingWin !== win) return;
    off();
    closeWired.delete(win);
    fn(win);
  });
  closeWired.set(win, { off, fn });
  // Owners may dispose a mirror directly when its guest window disappears.
  // That path never emits BEFORE_CLOSE; don't retain it through the bus.
  win.own(() => {
    off();
    closeWired.delete(win);
  });
}

/** Subscribe to semantic close events for every mounted window of one app. */
export function onAppWindowClose(app: string, fn: (win: Window) => void): () => void {
  return busOn<Window>(TOPIC_BEFORE_CLOSE, (win) => {
    if (win.app() === app) fn(win);
  });
}

/** The most recently focused semantic window for an app, including minimized windows. */
export function frontmostAppWindow(app: string): Window | null {
  return desktopWindowSystem().frontmost(app);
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
  defaultRightInset?: number;
  startClosed?: boolean;
  userClosed?: boolean;
  group?: string;
  groupLead?: boolean;
  /** Keep subordinate panels visible when their shared mobile layout stacks the group. */
  mobileGroupStack?: boolean;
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
  /** Changes nothing any more: every app window's title opens its Command
   *  Palette, which lists the rows of a menu given to
   *  `installAuxiliaryTitleMenu`. Goes with the legacy title-menu hooks. */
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
    onClose: manifest.onClose,
    setup(appWindow) {
      value = build(appWindow);
    },
  };
  const appWindow = await mountWindow(windowManifest);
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
  const { mountBuiltWindow } = await import("./mount.ts");
  await mountBuiltWindow({ ...manifest, onClose: manifest.onClose }, win);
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
    desktopWindowSystem().setOwner(win, owner);
    win.setGeometry({ left: rect.x, top: rect.y, width: rect.width, height: rect.height });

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
          if (action === "show-and-restore-owner") desktopWindowSystem().bringToFront(owner);
        }
        first = false;
      });
    });
    const stopOwnerClose = busOn(TOPIC_BEFORE_CLOSE, (closing: unknown) => {
      if (closing !== owner) return;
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
    setWindowCloseAction(win, null);
    if (win.lifecycle === "mounted") destroyWindowGroup(win);
  },
};

// ── Editor windows (DocumentLayout tear-off) ──
//
// A DocumentLayout tears a tab off into a new window by asking its app
// (`onTearOff`); `sdk/gui` cannot mount one itself. This is the default answer: a
// bare document window — a normal titlebar and a task button, holding only
// the app's DocumentLayout — OWNED by the window the tab came from, so it
// stacks above it, hides while it is minimized, hidden or on another desktop,
// and closes with it. The app fills the window (`build`, a layout with the
// source's drag key) and moves the tab's record in (`adopt`); the live pane
// follows on its own. An emptied editor window closes, and `closed` hands any
// tabs still in it back to the app. Wrench's editor windows are the consumer.

export interface EditorWindowSpec<T extends DocumentLayoutTab> {
  /** The window's visible title; a signal retitles it as it changes (a
   *  project renamed by Save As). */
  readonly label?: string | ReadSignal<string>;
  /** Fill the new window; return its DocumentLayout (same key as the source). */
  build(editor: Window, request: DocumentTearOffRequest): DocumentLayout<T>;
  /** Move the dragged tab's record into the new window (once per tab when
   *  a stored window is reopened: `request.tab` names each in turn). */
  adopt(editor: Window, request: DocumentTearOffRequest): void;
  /** The window is closing; any tabs still in it are the app's to rehome.
   *  `ownerClosed`: it goes because its owner closed — leave the tabs where
   *  they are, so a persisted layout still lists this window. */
  closed?(editor: Window, info: { readonly ownerClosed: boolean }): void;
}

let editorSerial = 0;

export function editorWindowTearOff<T extends DocumentLayoutTab>(
  spec: EditorWindowSpec<T>,
): (request: DocumentTearOffRequest) => void {
  async function open(request: DocumentTearOffRequest): Promise<void> {
    const { rect } = request;
    // A tab moved on out of an editor window goes with the window that owns
    // that one: the editor window it leaves closes once it is empty, and
    // would take a window it owned with it (and the tab inside).
    let owner = request.owner;
    for (let up = desktopWindowSystem().ownerOf(owner); up; up = desktopWindowSystem().ownerOf(up))
      owner = up;
    const label = spec.label;
    let layout: DocumentLayout<T> | null = null;
    const { win } = await mountToolkitWindow(
      {
        app: owner.app() ?? "editor",
        // The frame name must be unique per app; the visible label is the app's.
        title: `editor-window:${++editorSerial}`,
        label: typeof label === "string" ? label : label && untrack(() => label.get()),
        minimized: true,
        isolated: true,
        width: rect.width,
        height: rect.height,
        minWidth: 320,
        minHeight: 200,
      },
      (editor) => {
        layout = spec.build(editor, request);
        return layout;
      },
    );
    // The owner closed while this window mounted (a project closed as its
    // stored windows reopened): the close guard below would never fire.
    if (owner.lifecycle !== "mounted" || owner.isClosed()) {
      if (win.lifecycle === "mounted") destroyWindowGroup(win);
      return;
    }
    desktopWindowSystem().setOwner(win, owner);
    win.setGeometry({ left: rect.x, top: rect.y, width: rect.width, height: rect.height });
    if (label && typeof label !== "string") {
      const stopRetitle = effect(() => {
        const text = label.get();
        untrack(() => {
          if (win.lifecycle === "mounted") win.title(text);
        });
      });
      win.own(stopRetitle);
    }

    let first = true;
    let shown = false;
    const stopFollowing = effect(() => {
      const away = owner.isSuspended();
      untrack(() => {
        if (win.lifecycle !== "mounted") return;
        // A reopened (restored) window must not take the owner's focus.
        const action = floatOwnerFollow(first, away, !request.restore);
        if (action === "hide") hideSingleWindow(win);
        else if (action === "show" || action === "show-and-restore-owner") {
          showSingleWindow(win);
          // Only a reopened window's first show gives the owner back its
          // place; coming back from minimize or another desktop raises
          // nothing (and so steals no focus from what is in front).
          if (request.restore && !shown) desktopWindowSystem().bringToFront(owner);
          shown = true;
        }
        first = false;
      });
    });
    // Once, however the window goes: its own close, its owner's, or a
    // destroy that skips close.
    let torn = false;
    const teardown = (ownerClosed = false) => {
      if (torn) return;
      torn = true;
      stopFollowing();
      stopOwnerClose();
      spec.closed?.(win, { ownerClosed });
    };
    // Destroyed, not closed, with its owner: closeWindow refuses a window
    // still animating (fading in, or out with a minimized owner), and an
    // editor window must never outlive the window that owns it.
    const stopOwnerClose = busOn(TOPIC_BEFORE_CLOSE, (closing: unknown) => {
      if (closing !== owner) return;
      teardown(true);
      if (win.lifecycle === "mounted") destroyWindowGroup(win);
    });
    onWindowClose(win, () => teardown());
    win.own(() => teardown());
    const built = layout as DocumentLayout<T> | null;
    built?.onEmpty(() => {
      if (win.lifecycle === "mounted") closeWindow(win);
    });
    const restore = request.restore;
    if (restore) {
      for (const tab of restore.tabs) spec.adopt(win, { ...request, tab });
      built?.arrange(restore.value);
    } else spec.adopt(win, request);
  }
  return (request) => void open(request);
}

setDockFloatHost(floatDockPanel);

/** The Customize Toolbar sheets open now, one per window. */
const customizeSheets = new WeakMap<Window, Promise<void>>();

/** The desktop's Customize Toolbar host: the sheet is a dialog on the window
 *  around a `ToolbarCustomizer`, its Done button the dialog's only one. */
const customizeToolbar: ToolbarCustomizeHost = {
  open(owner) {
    const open = customizeSheets.get(owner);
    if (open) return open;
    const sheet = (async () => {
      const [{ customDialog }, { ToolbarCustomizer }] = await Promise.all([
        import("../dialog.ts"),
        import("../../gui/internal/widgets/toolbar-customizer.ts"),
      ]);
      if (owner.lifecycle !== "mounted") return;
      const body = new ToolbarCustomizer(owner).w(480);
      await customDialog({
        title: "Customize Toolbar",
        body,
        okLabel: "Done",
        cancel: false,
        parent: owner,
        initialFocus: body.well,
      }).result();
    })().finally(() => customizeSheets.delete(owner));
    customizeSheets.set(owner, sheet);
    return sheet;
  },
};
setToolbarCustomizeHost(customizeToolbar);
