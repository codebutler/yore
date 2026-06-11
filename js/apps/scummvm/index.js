// ScummVM — upstream emscripten port in a single cb-window. engine.js
// owns the wasm; this module owns the window + game picker overlay.
// Factory pattern: create() returns the instance; all state lives in
// the closure. The wasm can't be re-instantiated in place, so once a
// game boots the picker stays gone until the app quits (full teardown
// in onQuit, like DOOM).

import { importCss } from "../../css-import.js";
import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { isMobile } from "../../mobile.js";
import { loadTemplate } from "../../template-loader.js";
import { GAMES } from "./games.js";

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
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/scummvm/template.html", "tpl-scummvm"),
    });
    // 640×480 stage + 1px borders / 20px titlebar — same math as DOOM.
    if (!isMobile()) {
      w.style.width = "642px";
      w.style.height = "502px";
    }
    const r = /** @type {any} */ (w).$root;
    const gamesEl = r.querySelector(".svm-games");
    for (const g of GAMES) {
      const btn = document.createElement("button");
      btn.className = "svm-game-btn";
      btn.dataset.game = g.id;
      btn.append(g.label);
      const meta = document.createElement("span");
      meta.className = "svm-game-meta";
      meta.textContent = g.year + " · " + g.developer;
      btn.append(meta);
      gamesEl.append(btn);
    }
    r.addEventListener("click", (e) => {
      const btn = /** @type {HTMLButtonElement | null} */ (
        /** @type {HTMLElement} */ (e.target).closest(".svm-game-btn")
      );
      if (btn && !btn.disabled) bootGame(btn.dataset.game);
    });
    return w;
  }

  async function bootGame(gameId) {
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
        gameId,
        onProgress: ({ label: text, received, total }) => {
          if (label) label.textContent = text;
          if (bar && total) bar.value = Math.min(100, Math.round((received / total) * 100));
        },
      });
      stage.setAttribute("data-mode", "ready");
      queueMicrotask(() => canvas.focus({ preventScroll: true }));
    } catch (e) {
      console.warn("[scummvm] boot failed:", e);
      stage.setAttribute("data-mode", "pick");
      bootStarted = false;
    }
  }

  return {
    async show() {
      await ensureMounted();
      showWindowGroup(win());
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
