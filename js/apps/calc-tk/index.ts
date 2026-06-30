// Calc (toolkit) — a calculator built on the sdk/gui fluent widget toolkit.
//
// A normal pc app: it mounts a cb-window and hands the toolkit a WindowChrome
// (mount root + title + key routing) built from that window. All UI is declared
// with typed fluent widgets in ./calc.ts; there is no CSS in app code. The app
// is plain TypeScript — sw.js transpiles the .ts on fetch, no build step.

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { appWindows } from "../../app-registry.js";
import { mountCalc } from "./calc.ts";
import type { WindowChrome } from "../../../sdk/gui/toolkit.ts";

interface CbWindow {
  setTitle(title: string): void;
  setKeyHandler(fn: (e: KeyboardEvent) => boolean | void): void;
}

export function create() {
  function isVisible() {
    return appWindows("calc-tk").some((w) => !w.classList.contains("minimized"));
  }

  async function show() {
    const win = await mountWindow({
      app: "calc-tk",
      title: "Calc",
      minimized: true,
      noResize: true,
      noMaximize: true,
      body: () => {
        const mount = document.createElement("div");
        mount.className = "calc-mount";
        return mount;
      },
      setup(win: CbWindow, root: ParentNode) {
        const mount = root.querySelector(".calc-mount");
        if (!(mount instanceof HTMLElement)) return;
        const chrome: WindowChrome = {
          root: mount,
          setTitle: (title) => win.setTitle(title),
          onKey: (handler) =>
            win.setKeyHandler((e) =>
              handler({ key: e.key, ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey }),
            ),
        };
        mountCalc(chrome);
      },
    });
    showWindowGroup(win);
  }

  function hide() {
    for (const w of appWindows("calc-tk")) hideWindowGroup(w);
  }

  return { show, hide, isVisible };
}
