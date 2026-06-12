// ScummVM — upstream emscripten port in a single cb-window. engine.js
// owns the wasm; this module owns the window + the loading overlay.
// Launching the app boots straight into ScummVM's own launcher GUI
// with the three bundled games registered (engine.js seeds the ini),
// so quitting a game returns to the launcher — no custom picker.
// Factory pattern: create() returns the instance; all state lives in
// the closure. The wasm can't be re-instantiated in place, so the app
// fully tears down in onQuit (like DOOM).

import { importCss } from "../../css-import.js";
import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { isMobile } from "../../mobile.js";
import { loadTemplate } from "../../template-loader.js";

const styleSheet = importCss(import.meta.url, "./style.css");

export function create() {
  let mountPromise = null;
  let bootStarted = false;

  const win = () => document.querySelector('cb-window[app="scummvm"]');
  const root = () => /** @type {any} */ (win())?.$root ?? null;

  function ensureMounted() {
    if (!mountPromise) mountPromise = mount();
    return mountPromise;
  }

  async function mount() {
    const w = await mountWindow({
      app: "scummvm",
      title: "ScummVM",
      minWidth: 420,
      minHeight: 340,
      width: 642,
      height: 502,
      // The body is pure SDL output and the window tracks the engine's
      // canvas size (ResizeObserver in boot()); a user resize could
      // only ever expose dead space, so drop the handle (same as Calc,
      // Pinball, and the other fixed-content windows).
      noResize: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/scummvm/template.html", "tpl-scummvm"),
    });
    // 640×480 stage + 1px borders / 20px titlebar — same math as DOOM.
    if (!isMobile()) {
      w.style.width = "642px";
      w.style.height = "502px";
    }
    return w;
  }

  async function boot() {
    if (bootStarted) return;
    bootStarted = true;

    const r = root();
    const stage = /** @type {HTMLElement | null} */ (r?.querySelector(".svm-stage"));
    const canvas = /** @type {HTMLCanvasElement | null} */ (r?.querySelector(".svm-canvas"));
    if (!stage || !canvas) {
      bootStarted = false;
      return;
    }

    // Vendor probe — show the "not vendored" placeholder instead of a
    // cryptic fetch error if the artifacts are missing.
    let probe;
    try {
      probe = await fetch("vendor/scummvm/scummvm.wasm", { method: "HEAD" });
    } catch {
      probe = null;
    }
    if (!probe?.ok) {
      stage.setAttribute("data-mode", "empty");
      bootStarted = false;
      return;
    }

    stage.setAttribute("data-mode", "loading");
    const label = /** @type {HTMLElement} */ (stage.querySelector(".svm-progress-label"));
    const bar = /** @type {HTMLProgressElement} */ (stage.querySelector(".svm-progress"));
    try {
      const { bootEngine } = await import("./engine.js");
      await bootEngine({
        canvas,
        onProgress: ({ label: text, received, total }) => {
          if (label) label.textContent = text;
          if (bar && total) bar.value = Math.min(100, Math.round((received / total) * 100));
        },
      });
      stage.setAttribute("data-mode", "ready");
      // SDL drives the canvas attrs, and they aren't fixed at 640×480:
      // the launcher sizes itself off window.innerWidth/innerHeight
      // (720×540 on a 1440×900 viewport, bigger on retina laptops),
      // and games switch to their own resolution. Follow the canvas
      // with the stage + window so nothing gets clipped. Skip while
      // fullscreened (the canvas overlays the page) and ignore SDL's
      // transient 1×1 CreateWindow probe sizes.
      const ro = new ResizeObserver(() => {
        if (document.fullscreenElement) return;
        const cw = canvas.offsetWidth;
        const ch = canvas.offsetHeight;
        if (cw < 320 || ch < 200) return;
        stage.style.width = cw + "px";
        stage.style.height = ch + "px";
        const w = /** @type {HTMLElement | null} */ (win());
        if (w && !isMobile()) {
          w.style.width = cw + 2 + "px"; // 1px borders
          w.style.height = ch + 22 + "px"; // 20px titlebar + borders
        }
      });
      ro.observe(canvas);
      queueMicrotask(() => canvas.focus({ preventScroll: true }));
    } catch (e) {
      console.warn("[scummvm] boot failed:", e);
      stage.setAttribute("data-mode", "error");
      bootStarted = false;
    }
  }

  return {
    async show() {
      await ensureMounted();
      showWindowGroup(win());
      boot();
    },
    hide() {
      const w = win();
      if (w) hideWindowGroup(w);
    },
    isVisible() {
      const w = win();
      return !!(w && !w.classList.contains("minimized"));
    },
    async onQuit() {
      try {
        const { shutdownEngine } = await import("./engine.js");
        shutdownEngine();
      } catch (e) {
        console.warn("[scummvm] quit teardown failed:", e);
      }
      // Evict zombie windows so the next launch mounts fresh (registry
      // parks closed windows in DOM with data-closed=1).
      for (const w of document.querySelectorAll('cb-window[app="scummvm"]')) {
        w.remove();
      }
      mountPromise = null;
      bootStarted = false;
    },
  };
}
