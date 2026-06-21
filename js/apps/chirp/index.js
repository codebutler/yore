// js/apps/chirp/index.js
// Chirp — P2P microblog. Factory app: one singleton window with three
// tabs (Firehose, Following, Profile). This scaffold wires tab routing,
// window lifecycle, and a status line; feed/composer logic lands in the
// next tasks.

import { importCss } from "../../css-import.js";
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { loadTemplate } from "../../template-loader.js";

const APP_ID = "chirp";

export function create() {
  let win = null;
  let root = null;

  async function ensureWindow() {
    if (win) return win;
    const tpl = await loadTemplate("js/apps/chirp/template.html", "tpl-chirp");
    win = await mountWindow({
      app: APP_ID,
      title: "Chirp",
      singleton: true,
      width: 460,
      height: 600,
      styles: [styleSheet],
      setup(w, contentRoot) {
        root = contentRoot;
        root.appendChild(tpl);
        wireTabs(root);
      },
    });
    return win;
  }

  function wireTabs(r) {
    const tabs = r.querySelector(".chirp-tabs");
    tabs.addEventListener("tab-change", (e) => {
      const value = e.detail.value;
      for (const v of r.querySelectorAll(".chirp-view")) {
        v.hidden = v.getAttribute("data-view") !== value;
      }
    });
  }

  return {
    async show() {
      const w = await ensureWindow();
      showWindowGroup(w);
    },
    hide() {
      const w = getSingletonWindow(APP_ID);
      if (w) hideWindowGroup(w);
    },
    isVisible() {
      const w = getSingletonWindow(APP_ID);
      return !!(w && !w.dataset.closed && !w.classList.contains("minimized"));
    },
    onQuit() {
      win = null;
      root = null;
    },
  };
}
