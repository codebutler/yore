// gui-app.ts — mount an sdk/gui toolkit view inside a pc yore-window.
//
// Bridges the yore-window (app-mount / window-actions / app-registry) to the
// toolkit's WindowChrome, so a toolkit app only wires its own view and intents
// instead of repeating the mount/chrome/show/hide glue. This file is the ONE
// place the toolkit meets pc's DOM-bound window machinery; toolkit apps
// themselves stay DOM-free (the no-DOM gate, tsconfig.nodom.json).

import { mountWindow, type WindowManifest } from "./app-mount.ts";
import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from "./window-actions.ts";
import { on as busOn } from "./bus.ts";
import { appWindows } from "./app-registry.ts";
import { frontmostWindow } from "./window-manager/index.ts";
import { activateWindow } from "./windows.ts";
import { isTextInput } from "./keyboard.ts";
import { tooltip } from "./tooltip.ts";
import { paintGlyph } from "./icon-glyph.ts";
import {
  setTooltipProvider,
  setGlyphProvider,
  signal,
  type WindowChrome,
} from "../sdk/gui/toolkit.ts";
import { styleSheet } from "../sdk/gui/style-rule.ts";
// No OS-chrome custom-element registrations remain here: every toolkit widget
// now renders plain elements with absorbed styling. Sidebar/Tabs/Tree/
// EmptyState's custom elements are DELETED (Phase 2a), ShareStatus's is DELETED
// (Phase 2c), DataTable renders its table grid via the private DOM engine
// (sdk/gui/table-grid-dom.ts) instead of wrapping <yore-table> (Phase 2d — the
// element is retired), and Toolbar/ToolButton/MenuButton/Select stay registered
// elsewhere (app-mount.js/main.js) for the legacy/driver consumers that still
// construct them directly (Phase 2b) — so this bridge imports none of them.

// Route the toolkit's `Widget.tooltip(text)` through pc's tooltip manager once,
// and its `Glyph` widget through the icon painter.
setTooltipProvider((el, text) => void tooltip(el, text));
setGlyphProvider((el, spec) => paintGlyph(el, spec as Parameters<typeof paintGlyph>[1]));

// Adopt the toolkit's shared styleRule sheet into the DOCUMENT too (not just
// every app shadow root — see js/app-styles.js `appBaseSheets()`), so a
// body-mounted floater built from toolkit widgets one day (a menu, a
// dialog — the CLAUDE.md "App isolation" floaters that stay in
// document.body) can use `styleRule`-backed classes without any per-floater
// plumbing. This module runs once (ES module caching) the first time any
// toolkit app mounts, which is always well after the service worker has
// taken control of the page (gui-app.ts is only ever reached via a
// manifest's lazy `module: () => import("./index.ts")` thunk, never a
// static import from js/main.js — see CLAUDE.md's TypeScript section).
if (!document.adoptedStyleSheets.includes(styleSheet())) {
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, styleSheet()];
}

interface CbWindow {
  setTitle(title: string): void;
  setKeyHandler(fn: (e: KeyboardEvent) => boolean | void): void;
  classList: DOMTokenList;
}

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
  /** Tray icon id this window's minimize animation flies toward (tray-resident
   *  apps that still allow minimize, e.g. Egg). Passed through to mountWindow. */
  trayId?: string;
  /** Center the window on first mount. */
  center?: boolean;
  /** Lock the window body to a fixed aspect ratio (e.g. "1/1" for WASM-4's
   *  square 160×160 console) — passed straight through to mountWindow. */
  aspectBody?: string;
  width?: number;
  height?: number;
  minWidth?: number;
  minHeight?: number;
  // Tray-resident apps: the × hides the window (keeping services alive) rather
  // than quitting. The toolkit app supplies no DOM — gui-app wires it.
  hideOnClose?: boolean;
  /** Shadow-adopted sheets (mountWindow's `styles`). Toolkit apps normally
   *  pass nothing here — widgets that need a shared component sheet get it
   *  for free (`DataTable` rides the yore-table rules every app root already
   *  adopts — js/app-styles.js's `cbTableSheet()`). The escape hatch
   *  remains for DOM-owning drivers that host classic shared components
   *  (filer-window.ts's folder-view/path-bar sheets). */
  styles?: Array<CSSStyleSheet | Promise<CSSStyleSheet>>;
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

// Build a WindowChrome from a yore-window + the toolkit mount element. Exported
// so apps with custom lifecycle can mount a toolkit view themselves.
export function windowChrome(win: CbWindow, mount: HTMLElement): WindowChrome {
  // Reactive visibility for the view (chrome.visible): mirror the yore-window's
  // minimized/closed state so a view can pause its tickers in an effect
  // instead of a MutationObserver it isn't allowed to own (no-DOM gate).
  const el = win as unknown as HTMLElement;
  const isShown = () => el.isConnected && !el.classList.contains("minimized") && !el.dataset.closed;
  const visible = signal(isShown());
  new MutationObserver(() => visible.set(isShown())).observe(el, {
    attributes: true,
    attributeFilter: ["class", "data-closed"],
  });
  return {
    root: mount,
    setTitle: (title) => win.setTitle(title),
    onKey: (handler) =>
      win.setKeyHandler((e) =>
        handler({
          key: e.key,
          ctrl: e.ctrlKey,
          meta: e.metaKey,
          alt: e.altKey,
          shift: e.shiftKey,
          inText: isTextInput(e),
        }),
      ),
    activate: () => activateWindow(win as unknown as Element),
    visible,
    host: win,
  };
}

// A windowed toolkit app. `build(chrome)` runs once per opened window with a
// fresh mount and returns that window's per-instance value (engine, view, …).
// `active()` returns the value of the app's most-recently-focused window, so
// callers (scripting) reach the right instance without touching the DOM.
// `hooks.onShow` runs after each show (load data, focus); `hooks.onQuit` runs
// per live window when the registry tears the app down.
export function toolkitApp<T>(
  opts: ToolkitWindowOpts,
  build: (chrome: WindowChrome) => T,
  hooks: ToolkitAppHooks<T> = {},
) {
  // Keyed by the yore-window element; weak so a closed window's value is GC'd.
  const instances = new WeakMap<Element, T>();

  async function show() {
    const win = await mountWindow({
      ...opts,
      layeredBase: true,
      onClose: opts.hideOnClose ? hide : undefined,
      body: () => {
        const mount = document.createElement("div");
        mount.className = "yore-mount";
        mount.style.cssText = "width:100%;height:100%;min-width:0;min-height:0;";
        return mount;
      },
      setup(win: CbWindow, root: ParentNode) {
        const mount = root.querySelector(".yore-mount");
        if (mount instanceof HTMLElement) {
          const el = win as unknown as Element;
          const value = build(windowChrome(win, mount));
          instances.set(el, value);
          if (hooks.onClose) onWindowClose(el, () => hooks.onClose?.(value));
        }
      },
    });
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
    return appWindows(opts.app).some((w) => !w.classList.contains("minimized"));
  }
  function active(): T | undefined {
    const w = frontmostWindow(opts.app);
    return w ? instances.get(w) : undefined;
  }
  function onQuit() {
    if (!hooks.onQuit) return;
    for (const w of appWindows(opts.app)) {
      const value = instances.get(w);
      if (value !== undefined) hooks.onQuit(value);
    }
  }
  return { show, hide, isVisible, active, onQuit };
}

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
// Returns `{ win, value }` — the value for app .ts code (DOM-free per the
// no-DOM gate), the raw win for the DOM-owning `dom-host.js` sibling that
// actually needs it (geometry observers, dataset colors, contextmenu
// wiring — see js/apps/stickies/dom-host.js for the reference caller).
// This file is the sanctioned DOM boundary (same contract as toolkitApp
// above), so returning a raw DOM element here is intentional — just never
// import gui-app.ts's raw-win return from an app's DOM-free .ts source.
const instanceValues = new WeakMap<Element, unknown>();

export interface ToolkitInstanceWindowOpts {
  app: string;
  instanceKey: string | number;
  title: string;
  label?: string;
  width?: number;
  height?: number;
  minWidth?: number;
  minHeight?: number;
  minimized?: boolean;
  noResize?: boolean;
  noMaximize?: boolean;
  noMinimize?: boolean;
  noTaskButton?: boolean;
  sticky?: boolean;
  /** Structural chrome variant (mountWindow's `skin`) — e.g. "paper" for
   *  Stickies' borderless note look. Passed straight through; must reach
   *  mountWindow at construction time (see window-surface.ts). */
  skin?: string;
  rememberGeom?: boolean;
  /** Shadow-adopted sheets (mountWindow's `styles`) — for the rare
   *  instance-window app that still needs real CSS (pseudo-elements a
   *  toolkit widget can't express — Stickies' scrollbar thumb color). */
  styles?: Array<CSSStyleSheet | Promise<CSSStyleSheet>>;
  /** Override the × button (mountWindow's `onClose`) — e.g. Stickies
   *  routes it through a delete-confirmation flow instead of destroying
   *  the window outright. */
  onClose?: (win: unknown) => void | Promise<void>;
  /** File-backed document editors (Text, Page, Sheet, Paint) opt into the
   *  shared document-window chrome + lifecycle (titlebar menu, drafts,
   *  promotion, recents, rename-follow, close prompts). Passed straight to
   *  `mountWindow` (app-mount.js wires the chrome from it — see
   *  `.claude/rules/document-windows.md`); the toolkit treats it as opaque.
   *  The view drives the lifecycle (markDocumentEdited/followById/
   *  win._history/win._revert) through its typed app-local driver over the
   *  opaque win handle, same seam as filer/machines. */
  document?: unknown;
  /** Isolated-window flag passed through to mountWindow (document editors
   *  always isolate). */
  isolated?: boolean;
}

export async function mountToolkitInstanceWindow<T>(
  opts: ToolkitInstanceWindowOpts,
  build: (chrome: WindowChrome) => T,
): Promise<{ win: unknown; value: T }> {
  const win = await mountWindow({
    ...opts,
    layeredBase: true,
    body: () => {
      const mount = document.createElement("div");
      mount.className = "yore-mount";
      mount.style.cssText = "width:100%;height:100%;min-width:0;min-height:0;";
      return mount;
    },
    setup(win: CbWindow, root: ParentNode) {
      const mount = root.querySelector(".yore-mount");
      if (mount instanceof HTMLElement) {
        instanceValues.set(win as unknown as Element, build(windowChrome(win, mount)));
      }
    },
    // `document` is opaque to the toolkit (typed `unknown` above); app-mount
    // wires the DocumentCfg. Cast past WindowManifest's concrete `document`.
  } as WindowManifest);
  return {
    win: win as unknown as Element,
    value: instanceValues.get(win as unknown as Element) as T,
  };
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
// Signature takes/hands back an OPAQUE `unknown` handle (not `Element`) — the
// no-DOM-typed callers this seam exists for (scribe, terminal) pass their own
// structural window-handle type straight through with no cast; the DOM cast
// lives here, once, at this platform boundary.
const closeWired = new WeakSet<object>();

export function onWindowClose(win: unknown, fn: (win: unknown) => void): void {
  if (typeof win !== "object" || win === null) return;
  if (closeWired.has(win)) return;
  closeWired.add(win);
  const off = busOn(TOPIC_BEFORE_CLOSE, (closingWin: unknown) => {
    if (closingWin !== win) return;
    off();
    fn(win);
  });
}

// A generic toolkit-mount + WindowChrome bridge for AD-HOC / sheet / secondary
// windows that neither toolkitApp's singleton path nor mountToolkitInstanceWindow's
// instanceKey path cover — e.g. Machines' "New Virtual Machine" gallery sheet
// (mountWindow's `sheet` option, no instanceKey) and Scribe's per-window editor+
// REPL panes. Both hand-roll the same yore-mount div + querySelector + windowChrome
// dance inline; this factors it into one call. `manifest` is passed straight to
// mountWindow (any option works) minus body/setup, which this owns; `build(chrome)`
// runs against the mount point like toolkitApp's body callback. Unlike
// mountToolkitInstanceWindow it does NOT remember `build`'s value across a cache
// hit — use that one when the built value must survive caching. Returns
// `{ win, value }` — same DOM-boundary contract (raw win for the caller's own
// dom-host sibling, value for app .ts).
export async function mountToolkitWindow<T>(
  manifest: Record<string, unknown>,
  build: (chrome: WindowChrome) => T,
): Promise<{ win: unknown; value: T | undefined }> {
  let value: T | undefined;
  const win = await mountWindow({
    ...manifest,
    layeredBase: true,
    body: () => {
      const mount = document.createElement("div");
      mount.className = "yore-mount";
      mount.style.cssText = "width:100%;height:100%;min-width:0;min-height:0;";
      return mount;
    },
    setup(win: CbWindow, root: ParentNode) {
      const mount = root.querySelector(".yore-mount");
      if (mount instanceof HTMLElement) value = build(windowChrome(win, mount));
    },
    // `manifest` is a caller-supplied Record — app/title/etc. are validated at
    // the caller. Cast to the concrete WindowManifest the mount expects.
  } as unknown as WindowManifest);
  return { win: win as unknown as Element, value };
}
