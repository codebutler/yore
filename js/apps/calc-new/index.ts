// Calc (new) — pc app shell that mounts the TypeScript toolkit calculator
// (sdk/gui/calc.ts) into a real cb-window. This file is the seam between pc's
// .js app SDK and the transport-agnostic .ts toolkit: it creates the window,
// builds a DomHost over the window's shadow-root body, routes keys through the
// window's key broker, and hands off to mountCalc(). It is itself .ts, so the
// service worker (sw.js) transpiles it on launch.
//
// Reuses the existing calc style.css (calc-display / calc-keys / calc-key…) so
// it renders pixel-identical to the original calc.

import { mountWindow } from "../../app-mount.js";
import { importCss } from "../../css-import.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { appWindows } from "../../app-registry.js";
import { DomHost } from "../../../sdk/gui/dom-host.ts";
import { mountCalc } from "../../../sdk/gui/calc.ts";

const styleSheet = importCss(import.meta.url, "../calc/style.css");

export function create() {
  function isVisible() {
    return appWindows("calc-new").some((w) => !w.classList.contains("minimized"));
  }

  async function show() {
    const win = await mountWindow({
      app: "calc-new",
      title: "Calc (new)",
      minimized: true,
      noResize: true,
      noMaximize: true,
      styles: [styleSheet],
      body: () => {
        const body = document.createElement("div");
        body.className = "calc-body";
        return body;
      },
      setup(win, root) {
        const mount = root.querySelector(".calc-body");
        if (!mount) return;
        const host = new DomHost(mount, (title) => win.setTitle(title), win);
        mountCalc(host);
        win.setTitle("Calc (new)"); // keep the app title (toolkit sets "Calc")
      },
    });
    showWindowGroup(win);
  }

  function hide() {
    for (const w of appWindows("calc-new")) hideWindowGroup(w);
  }

  return { show, hide, isVisible };
}
