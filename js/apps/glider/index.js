// Glider — paper-airplane house-traversal game faithful to John
// Calhoun's 1988 Mac original. Pattern A (single-entry, canvas-only
// physics) matching js/apps/pinball/index.js. Fixed 512x342 playfield
// — the classic compact-Mac screen. 1-bit visuals are drawn
// programmatically (see game.js); palette inverts under dark mode by
// sampling `prefers-color-scheme` in the render loop.

import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root by mountWindow (manifest `styles`),
// not the global document — the window is isolated.
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { loadTemplate } from "../../template-loader.js";
import { isTextInput } from "../../keyboard.js";

import { createGame, stepGame, renderGame } from "./game.js";
import { play as playFx } from "./sounds.js";

const TITLE = "Glider";
const W = 512;
const H = 342;

export function create() {
  // ── Mutable state ────────────────────────────────────────────────
  let win = null;
  let canvas = null;
  let ctx = null;
  let overlayEl = null;
  let roomEl = null;
  let livesEl = null;
  let scoreEl = null;
  let rafId = null;
  let lastT = 0;

  // Game state — owned by ./game.js. We hold a reference so input
  // handlers can flip plane.facing without going through a setter.
  let game = null;

  // Input flags read by the physics step. Kept on the host side so
  // onQuit() can zero them without touching game internals.
  const input = {
    leftHeld: false,
    rightHeld: false,
  };

  // Pause is a host-side concept (the step is simply skipped) so the
  // physics module stays oblivious. Set via Escape.
  let paused = false;

  // ── Lifecycle ────────────────────────────────────────────────────

  function isVisible() {
    const w = win || getSingletonWindow("glider");
    return !!(w && !w.classList.contains("minimized") && !w.dataset.closed);
  }

  async function show() {
    const mountedWin = await mountWindow({
      app: "glider",
      title: TITLE,
      singleton: true,
      minimized: true,
      noResize: true,
      noMaximize: true,
      isolated: true,
      styles: [styleSheet],
      minWidth: W,
      minHeight: H + 60,
      body: () => loadTemplate("js/apps/glider/template.html", "tpl-glider"),
      setup: wireUp,
    });
    showWindowGroup(mountedWin);
    if (!game || game.phase === "won" || game.phase === "lost") {
      startNewGame();
    }
    if (rafId === null) {
      document.addEventListener("keyup", onDocumentKeyUp, true);
      lastT = performance.now();
      rafId = requestAnimationFrame(loop);
    }
  }

  function hide() {
    if (win) hideWindowGroup(win);
  }

  function onQuit() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    document.removeEventListener("keyup", onDocumentKeyUp, true);
    input.leftHeld = input.rightHeld = false;
    paused = false;
  }

  function loop(now) {
    rafId = requestAnimationFrame(loop);
    if (!win || win.classList.contains("minimized")) {
      lastT = now;
      return;
    }
    const dt = now - lastT;
    lastT = now;
    if (!game) return;
    if (!paused) stepGame(game, dt, input, onPhaseChange, playFx);
    renderGame(game, ctx, W, H, isDarkMode());
    syncHud();
  }

  function onPhaseChange(phase) {
    if (phase === "won") {
      showOverlay("YOU MADE IT!", `Score: ${game.score} · Click for new game`);
    } else if (phase === "lost") {
      showOverlay("GAME OVER", `Score: ${game.score} · Click to play again`);
    }
  }

  function startNewGame() {
    game = createGame();
    paused = false;
    setOverlay(null);
    syncHud();
  }

  function setOverlay(content) {
    if (!overlayEl) return;
    overlayEl.replaceChildren();
    if (!content) {
      overlayEl.classList.remove("is-visible");
      return;
    }
    overlayEl.append(content);
    overlayEl.classList.add("is-visible");
  }

  // Build the overlay content as DOM nodes (not innerHTML) so the
  // template is statically authored without going through the parser.
  function showOverlay(title, sub) {
    const frag = document.createDocumentFragment();
    const t = document.createElement("div");
    t.className = "glider-overlay-title";
    t.textContent = title;
    const s = document.createElement("div");
    s.className = "glider-overlay-sub";
    s.textContent = sub;
    frag.append(t, s);
    setOverlay(frag);
  }

  function onOverlayClick() {
    if (!game) return;
    if (game.phase === "won" || game.phase === "lost") startNewGame();
    else if (paused) {
      paused = false;
      setOverlay(null);
    }
  }

  function syncHud() {
    if (roomEl) roomEl.textContent = game.room?.label || "—";
    if (livesEl) livesEl.textContent = String(game.lives ?? 3);
    if (scoreEl) scoreEl.textContent = String(game.score ?? 0);
  }

  function isDarkMode() {
    return !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  }

  // ── Input ────────────────────────────────────────────────────────

  function onKeyDown(e) {
    if (isTextInput(e)) return false;
    if (e.metaKey || e.ctrlKey || e.altKey) return false;
    if (!game) return false;
    const k = e.key;
    if (k === "ArrowLeft") {
      input.leftHeld = true;
      game.plane.facing = -1;
      return true;
    }
    if (k === "ArrowRight") {
      input.rightHeld = true;
      game.plane.facing = +1;
      return true;
    }
    if (k === " " || k === "Spacebar") {
      if (game.phase === "playing") game.plane.facing = -game.plane.facing;
      return true;
    }
    if (k === "Escape") {
      if (game.phase === "won" || game.phase === "lost") {
        startNewGame();
      } else {
        paused = !paused;
        if (paused) showOverlay("PAUSED", "Esc to resume");
        else setOverlay(null);
      }
      return true;
    }
    return false;
  }

  function onDocumentKeyUp(e) {
    if (!win || win.classList.contains("minimized")) return;
    const k = e.key;
    if (k === "ArrowLeft") input.leftHeld = false;
    if (k === "ArrowRight") input.rightHeld = false;
  }

  // ── Mount ────────────────────────────────────────────────────────

  function wireUp(mountedWin, root) {
    win = mountedWin;
    canvas = /** @type {HTMLCanvasElement} */ (root.querySelector("#glider-canvas"));
    ctx = canvas.getContext("2d");
    if (ctx) ctx.imageSmoothingEnabled = false;
    overlayEl = root.querySelector("#glider-overlay");
    roomEl = root.querySelector("#glider-room");
    livesEl = root.querySelector("#glider-lives");
    scoreEl = root.querySelector("#glider-score");

    overlayEl.addEventListener("click", onOverlayClick);
    root.querySelector('[data-act="new-game"]')?.addEventListener("click", () => startNewGame());
    win.setKeyHandler(onKeyDown);
  }

  return { show, hide, isVisible, onQuit };
}
