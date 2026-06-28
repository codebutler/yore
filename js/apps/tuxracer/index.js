// Extreme Tux Racer — the TuxRacer.js WebGL2 port (vendor/tuxracer/),
// hosted in a single cb-window. The engine fetches its own GPL assets
// from vendor/tuxracer/assets/ and runs its own RAF loop; startGame()
// returns a { stop() } handle we call on quit to cancel that loop.
//
// The engine looks its DOM up by element id (document.getElementById),
// which can't pierce the window's shadow root — so while booting we shim
// document.getElementById to resolve the game's ids (canvases + HUD
// spans) against the shadow root, then restore it.

import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root by mountWindow (via the
// manifest's `styles`), not the global document — the window is isolated.
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { installCanvasRefocus } from "../../wasm-canvas.js";

// The engine's DOM element ids (see template.html).
const GAME_IDS = [
  "game-canvas",
  "game-speed-canvas",
  "game-touch-stick-canvas",
  "game-points",
  "game-time-minutes",
  "game-time-seconds",
  "game-time-deciseconds",
  "game-speed-text",
];

export function create() {
  /** @type {{ stop(): void } | null} */
  let gameHandle = null;
  let booting = false;

  // getElementById shim state — restored as soon as booting finishes.
  /** @type {((id: string) => HTMLElement | null) | null} */
  let origGetElementById = null;

  function win() {
    return getSingletonWindow("tuxracer");
  }

  function isVisible() {
    const w = win();
    return !!(w && !w.classList.contains("minimized"));
  }

  function ensureWindow() {
    return mountWindow({
      app: "tuxracer",
      title: "Tux Racer",
      singleton: true,
      width: 800,
      height: 600,
      minWidth: 320,
      minHeight: 240,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/tuxracer/template.html", "tpl-tuxracer"),
    });
  }

  function installIdShim(root) {
    origGetElementById = document.getElementById.bind(document);
    document.getElementById = (id) => {
      if (GAME_IDS.includes(id)) {
        return /** @type {HTMLElement | null} */ (root.querySelector("#" + id));
      }
      return origGetElementById(id);
    };
  }

  function restoreIdShim() {
    if (origGetElementById) document.getElementById = origGetElementById;
    origGetElementById = null;
  }

  async function bootGame(w) {
    const root = w.$root;
    if (!root) return;
    const canvas = root.querySelector(".game-canvas");
    const overlay = root.querySelector(".loading-overlay");

    installCanvasRefocus(canvas, { isLive: () => !!gameHandle });
    canvas.focus?.({ preventScroll: true });

    installIdShim(root);
    try {
      const { startGame } = await import("../../../vendor/tuxracer/tuxracer.mjs");
      gameHandle = await startGame({ assetBase: "vendor/tuxracer/" });
      if (overlay) overlay.hidden = true;
    } catch (err) {
      console.warn("[tuxracer] boot failed:", err);
      const span = overlay?.querySelector("span");
      if (span) span.textContent = "Failed to load: " + (err?.message || err);
    } finally {
      restoreIdShim();
    }
  }

  async function show() {
    const w = await ensureWindow();
    showWindowGroup(w);
    if (!gameHandle && !booting) {
      booting = true;
      try {
        await bootGame(w);
      } finally {
        booting = false;
      }
    } else {
      w.$root?.querySelector(".game-canvas")?.focus?.({ preventScroll: true });
    }
  }

  function hide() {
    const w = win();
    if (w) hideWindowGroup(w);
  }

  function onQuit() {
    try {
      gameHandle?.stop();
    } catch (e) {
      console.warn("[tuxracer] stop failed:", e);
    }
    // The engine's stop() only cancels the RAF loop — it leaves the
    // looping background music (racing/winning/losing tracks) playing,
    // since those are howler.js Howls independent of the game loop. The
    // bundled howler exposes its global as globalThis.Howler; unload()
    // stops every sound and frees the decoded buffers (a fresh launch
    // re-inits its own Howls), so closing the window silences the music.
    try {
      /** @type {any} */ (globalThis).Howler?.unload?.();
    } catch (e) {
      console.warn("[tuxracer] audio teardown failed:", e);
    }
    gameHandle = null;
    restoreIdShim();
  }

  return { show, hide, isVisible, onQuit };
}
