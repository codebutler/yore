// DOSBox — DOSBox (MS-DOS emulator) compiled to wasm via js-dos 6.22,
// vendored under vendor/dosbox/. Single cb-window that boots straight to a
// C:\> prompt. engine.js owns the wasm + canvas; this module owns the
// window lifecycle and the boot-state overlay.

import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root by mountWindow (via the manifest's
// `styles`), not the global document — the window is isolated.
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";

export function create() {
  function win() {
    return getSingletonWindow("dosbox");
  }

  function isVisible() {
    const w = win();
    return !!(w && !w.classList.contains("minimized"));
  }

  async function show() {
    const w = await mountWindow({
      app: "dosbox",
      title: "DOSBox",
      singleton: true,
      // 640×400 canvas + 1px borders + 20px titlebar → snug content fit.
      width: 642,
      height: 422,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/dosbox/template.html", "tpl-dosbox"),
      setup: wireUp,
    });
    showWindowGroup(w);
    // Pull focus to the canvas so the very next keystroke reaches DOS.
    const canvas = w.$root?.querySelector(".dosbox-canvas");
    queueMicrotask(() => canvas?.focus?.({ preventScroll: true }));
  }

  function hide() {
    const w = win();
    if (w) hideWindowGroup(w);
  }

  async function wireUp(w, root) {
    const stage = root.querySelector(".dosbox-stage");
    const canvas = root.querySelector(".dosbox-canvas");
    if (!stage || !canvas) return;

    // SDL2 pulls keys off the focused canvas; any pointer activity inside
    // the window (titlebar, padding) would steal focus, so re-grab it.
    const refocus = () => {
      if (canvas.isConnected && root.activeElement !== canvas) {
        canvas.focus({ preventScroll: true });
      }
    };
    w.addEventListener("pointerdown", refocus, true);
    w.addEventListener("focusin", refocus, true);

    try {
      const { bootEngine } = await import("./engine.js");
      await bootEngine({ canvas });
      stage.setAttribute("data-state", "ready");
      queueMicrotask(() => canvas.focus({ preventScroll: true }));
    } catch (err) {
      console.warn("[dosbox] boot failed:", err);
      stage.setAttribute("data-state", "error");
      const errEl = root.querySelector('.dosbox-overlay[data-when="error"]');
      const msg = root.querySelector(".dosbox-errmsg");
      if (errEl) errEl.hidden = false;
      if (msg) msg.textContent = "DOSBox failed to start: " + (err?.message || err);
    }
  }

  async function onQuit() {
    try {
      const { shutdownEngine } = await import("./engine.js");
      shutdownEngine();
    } catch (e) {
      console.warn("[dosbox] quit teardown failed:", e);
    }
  }

  return { show, hide, isVisible, onQuit };
}
