// gui-app.ts — mount an sdk/gui toolkit view inside a pc cb-window.
//
// Bridges the cb-window (app-mount / window-actions / app-registry) to the
// toolkit's WindowChrome, so a toolkit app's index only wires its own view and
// intents instead of repeating the mount/chrome/show/hide glue.

import { mountWindow } from "./app-mount.js";
import { showWindowGroup, hideWindowGroup } from "./window-actions.js";
import { appWindows } from "./app-registry.js";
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

function chromeFor(win: CbWindow, mount: HTMLElement): WindowChrome {
  return {
    root: mount,
    setTitle: (title) => win.setTitle(title),
    onKey: (handler) =>
      win.setKeyHandler((e) =>
        handler({ key: e.key, ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey }),
      ),
  };
}

// A windowed toolkit app. `build(chrome, win)` runs once per opened window with
// a fresh mount; the return value is the standard show/hide/isVisible surface.
export function toolkitApp(
  opts: ToolkitWindowOpts,
  build: (chrome: WindowChrome, win: Element) => void,
) {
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
        if (mount instanceof HTMLElement) build(chromeFor(win, mount), win as unknown as Element);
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
  return { show, hide, isVisible };
}
