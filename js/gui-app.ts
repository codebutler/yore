// gui-app.ts — mount an sdk/gui toolkit view inside a pc cb-window.
//
// Bridges the cb-window (app-mount / window-actions / app-registry) to the
// toolkit's WindowChrome, so a toolkit app only wires its own view and intents
// instead of repeating the mount/chrome/show/hide glue. This file is the ONE
// place the toolkit meets pc's DOM-bound window machinery; toolkit apps
// themselves stay DOM-free (the no-DOM gate, tsconfig.nodom.json).

import { mountWindow } from "./app-mount.js";
import { showWindowGroup, hideWindowGroup } from "./window-actions.js";
import { appWindows } from "./app-registry.js";
import { frontmostWindow } from "./window-manager/index.js";
import { activateWindow } from "./windows.js";
import { isTextInput } from "./keyboard.js";
import { tooltip } from "./tooltip.js";
import { paintGlyph } from "./icon-glyph.js";
import {
  setTooltipProvider,
  setGlyphProvider,
  signal,
  type WindowChrome,
} from "../sdk/gui/toolkit.ts";
// Register the OS chrome custom elements toolkit widgets wrap (Sidebar →
// cb-sidebar, Select → cb-select): the toolkit constructs the tags but can't
// import js/. (cb-select is also registered by app-mount at boot; the explicit
// import keeps this bridge self-contained.)
import "./components/cb-sidebar.js";
import "./components/cb-select.js";
import "./components/cb-tabs.js";
import "./components/cb-toolbar.js";
import "./components/cb-tree.js";

// Route the toolkit's `Widget.tooltip(text)` through pc's tooltip manager once,
// and its `Glyph` widget through the icon painter.
setTooltipProvider((el, text) => void tooltip(el, text));
setGlyphProvider((el, spec) => paintGlyph(el, spec as Parameters<typeof paintGlyph>[1]));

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
  width?: number;
  height?: number;
  minWidth?: number;
  minHeight?: number;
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
  onQuit?: (value: T) => void;
}

// Build a WindowChrome from a cb-window + the toolkit mount element. Exported
// so apps with custom lifecycle can mount a toolkit view themselves.
export function windowChrome(win: CbWindow, mount: HTMLElement): WindowChrome {
  // Reactive visibility for the view (chrome.visible): mirror the cb-window's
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
  // Keyed by the cb-window element; weak so a closed window's value is GC'd.
  const instances = new WeakMap<Element, T>();

  async function show() {
    const win = await mountWindow({
      ...opts,
      onClose: opts.hideOnClose ? hide : undefined,
      body: () => {
        const mount = document.createElement("div");
        mount.className = "tk-mount";
        mount.style.cssText = "width:100%;height:100%;min-width:0;min-height:0;";
        return mount;
      },
      setup(win: CbWindow, root: ParentNode) {
        const mount = root.querySelector(".tk-mount");
        if (mount instanceof HTMLElement) {
          instances.set(win as unknown as Element, build(windowChrome(win, mount)));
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
