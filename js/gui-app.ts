// gui-app.ts — mount an sdk/gui toolkit view inside a pc cb-window.
//
// Bridges the cb-window (app-mount / window-actions / app-registry) to the
// toolkit's WindowChrome, so a toolkit app's index only wires its own view and
// intents instead of repeating the mount/chrome/show/hide glue.

import { mountWindow } from "./app-mount.js";
import { showWindowGroup, hideWindowGroup } from "./window-actions.js";
import { appWindows } from "./app-registry.js";
import { frontmostWindow } from "./window-manager/index.js";
import type { WindowChrome } from "../sdk/gui/toolkit.ts";

interface CbWindow {
  setTitle(title: string): void;
  setKeyHandler(fn: (e: KeyboardEvent) => boolean | void): void;
}

export interface ToolkitWindowOpts {
  app: string;
  title: string;
  minimized?: boolean;
  noResize?: boolean;
  noMaximize?: boolean;
}

// Build a WindowChrome from a cb-window + the toolkit mount element. Exported
// so apps with custom lifecycle (Tasks) can mount a toolkit view themselves.
export function windowChrome(win: CbWindow, mount: HTMLElement): WindowChrome {
  return {
    root: mount,
    setTitle: (title) => win.setTitle(title),
    onKey: (handler) =>
      win.setKeyHandler((e) =>
        handler({ key: e.key, ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey }),
      ),
  };
}

// A windowed toolkit app. `build(chrome)` runs once per opened window with a
// fresh mount and returns that window's per-instance value (e.g. an engine).
// `active()` returns the value of the app's most-recently-focused window, so
// callers (scripting) reach the right instance without touching the DOM.
export function toolkitApp<T>(opts: ToolkitWindowOpts, build: (chrome: WindowChrome) => T) {
  // Keyed by the cb-window element; weak so a closed window's value is GC'd.
  const instances = new WeakMap<Element, T>();

  async function show() {
    const win = await mountWindow({
      ...opts,
      body: () => {
        const mount = document.createElement("div");
        mount.className = "tk-mount";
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
  }
  function hide() {
    for (const w of appWindows(opts.app)) hideWindowGroup(w);
  }
  function isVisible() {
    return appWindows(opts.app).some((w) => !w.classList.contains("minimized"));
  }
  function active(): T | undefined {
    const w = frontmostWindow(opts.app);
    return w ? instances.get(w) : undefined;
  }
  return { show, hide, isVisible, active };
}
