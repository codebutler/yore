// Hearts — single-game windowed app. Thin shell around hearts.js (the
// game module formerly bundled into the multi-game Cards app). The game
// itself owns its own status/score/pass UI inside the board.

import { tooltip } from "../../tooltip.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { activateWindow } from "../../windows.js";
import { isTextInput } from "../../keyboard.js";
import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { makeHistory } from "../../card-engine/history.js";
import { isMuted, setMuted, play as sfx } from "../../card-engine/sfx.js";
import { getState, setState, recordWin, recordLoss } from "../../card-engine/persist.js";

import * as hearts from "./hearts.js";
import { applyIconMaskStyle } from "../../lib/pc-ui-recipes/icon.js";

// Body content styles, adopted into the window's shadow root by mountWindow
// (manifest `styles`) — the window is isolated. Inlined from the former
// js/apps/hearts/style.css; the file was deleted in the Phase 2 sweep.
// Shares the engine-visual rules (.card, .pile, .card-back, etc.) with
// Solitaire but each app keeps its own copy so the .card combo can't
// bleed into the timeline like it did when these escaped into the global
// sheet.
const APP_CSS = `
.hearts-app {
  display: flex;
  flex-direction: column;
  font-family: 'VT323', monospace;
}

/* ── Menu strip ─────────────────────────────────────────────────────── */
.hearts-menu {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 8px;
  border-bottom: 1px solid rgb(var(--c-accent) / 0.3);
  background: rgb(var(--c-accent) / 0.06);
  flex: 0 0 auto;
}
.hearts-menu-title {
  font-family: 'Instrument Serif', serif;
  font-size: 20px;
  color: rgb(var(--c-fg));
  padding: 0 4px;
}
.hearts-menu-spacer { flex: 1 1 auto; }
.hearts-menu button {
  font-family: 'VT323', monospace;
  font-size: 16px;
  padding: 4px 10px;
  border: 1px solid rgb(var(--c-accent) / 0.4);
  background: var(--bg-button);
  color: rgb(var(--c-fg) / 0.9);
  cursor: var(--cursor-pointer);
  line-height: 1;
}
.hearts-menu button:hover:not(:disabled) { background: rgb(var(--c-accent) / 0.12); }
.hearts-menu button:active:not(:disabled) { background: rgb(var(--c-accent) / 0.22); }
.hearts-menu button:disabled { opacity: 0.45; cursor: var(--cursor-default); }

/* ── Felt board ─────────────────────────────────────────────────────── */
.hearts-board {
  position: relative;
  flex: 0 0 auto;
  overflow: hidden;
  background:
    radial-gradient(circle at 30% 20%, rgb(var(--c-accent) / 0.08), transparent 60%),
    radial-gradient(circle at 70% 80%, rgb(var(--c-accent) / 0.10), transparent 55%),
    rgb(var(--c-accent) / 0.05);
  padding: 14px;
  box-sizing: content-box;
}

/* ── Pile slots ─────────────────────────────────────────────────────── */
.pile {
  position: absolute;
  box-sizing: border-box;
  border: 1px dashed rgb(var(--c-accent) / 0.35);
  border-radius: 4px;
  background: rgb(var(--c-accent) / 0.03);
}
.pile.pile-trick { border: none; background: transparent; }
.pile.pile-hand  { border: none; background: transparent; }
.pile-label {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: 'VT323', monospace;
  font-size: 26px;
  color: rgb(var(--c-fg) / 0.35);
  pointer-events: none;
}

/* ── Cards ──────────────────────────────────────────────────────────── */
.card {
  position: absolute;
  box-sizing: border-box;
  border: 1px solid rgb(20 30 60 / 0.55);
  border-radius: 4px;
  background: #fdfdfb;
  cursor: var(--cursor-pointer);
  font-family: 'Geist Mono', 'VT323', monospace;
  font-weight: 500;
  box-shadow: 0 1px 2px rgb(0 0 0 / 0.18);
  transition: box-shadow 0.12s ease;
  touch-action: none;
}
.hearts-board .pile { touch-action: none; }
.card.red    { color: #b8202a; }
.card.black  { color: #0d0f1a; }
.card.dragging { box-shadow: 0 6px 14px rgb(0 0 0 / 0.35); cursor: var(--cursor-grabbing); }
.card.selected { outline: 2px solid rgb(var(--c-accent) / 1); outline-offset: 1px; }
.card.covered { cursor: var(--cursor-default); }
.card.hearts-selected {
  outline: 2px solid rgb(var(--c-accent) / 0.9);
  outline-offset: 1px;
  transform: translateY(-8px);
  transition: transform 0.12s ease;
}

@media (prefers-color-scheme: dark) {
  .card { background: #efeee8; border-color: rgb(220 230 245 / 0.4); }
  .card.red { color: #c63a44; }
  .card.black { color: #0d0f1a; }
}

/* Card face anatomy */
.card-corner {
  position: absolute;
  font-size: 11px;
  line-height: 1.05;
  text-align: center;
  white-space: pre-line;
  font-weight: 700;
  padding: 2px 3px 0;
}
.card-corner.tl { top: 0; left: 0; }
.card-corner.br { bottom: 0; right: 0; transform: rotate(180deg); transform-origin: center; }
.card-pip {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 28px;
  pointer-events: none;
}

/* Card back — cross-hatched diamond */
.card.down { background: transparent; }
.card.down .card-back {
  position: absolute;
  inset: 2px;
  background:
    repeating-linear-gradient(45deg,
      rgb(var(--c-accent) / 0.55) 0 4px,
      rgb(var(--c-accent) / 0.85) 4px 8px),
    repeating-linear-gradient(-45deg,
      rgb(var(--c-accent) / 0.0) 0 6px,
      rgb(var(--c-accent) / 0.18) 6px 12px),
    rgb(var(--c-accent) / 0.6);
  border-radius: 3px;
}

/* ── Hearts-specific overlays ───────────────────────────────────────── */
.hearts-status {
  position: absolute;
  bottom: 6px;
  left: 50%;
  transform: translateX(-50%);
  font-family: 'VT323', monospace;
  font-size: 18px;
  color: rgb(var(--c-fg) / 0.9);
  pointer-events: none;
}
.hearts-pass-btn {
  position: absolute;
  top: 6px;
  left: 50%;
  transform: translateX(-50%);
  font-family: 'VT323', monospace;
  font-size: 16px;
  padding: 4px 16px;
  border: 1px solid rgb(var(--c-accent) / 0.6);
  background: rgb(var(--c-accent) / 0.18);
  color: rgb(var(--c-fg));
  cursor: var(--cursor-pointer);
}
.hearts-pass-btn:disabled { opacity: 0.45; cursor: var(--cursor-default); }
.hearts-match-over {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgb(0 0 0 / 0.35);
  z-index: 1500;
  backdrop-filter: blur(2px);
}
.hearts-match-card {
  min-width: 240px;
  padding: 18px 22px;
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-accent) / 0.5);
  box-shadow: 0 8px 24px rgb(0 0 0 / 0.4);
  font-family: 'VT323', monospace;
  color: rgb(var(--c-fg));
  text-align: center;
}
.hearts-match-card h2 {
  margin: 0 0 12px;
  font-family: 'Instrument Serif', serif;
  font-weight: 400;
  font-size: 30px;
  letter-spacing: 0.02em;
}
.hearts-match-row {
  display: grid;
  grid-template-columns: 24px 1fr auto;
  gap: 8px;
  padding: 4px 6px;
  font-size: 18px;
}
.hearts-match-row.winner {
  background: rgb(var(--c-accent) / 0.16);
  font-weight: 600;
}
.hearts-match-btn {
  margin-top: 14px;
  padding: 6px 18px;
  font-family: 'VT323', monospace;
  font-size: 16px;
  border: 1px solid rgb(var(--c-accent) / 0.6);
  background: rgb(var(--c-accent) / 0.18);
  color: rgb(var(--c-fg));
  cursor: var(--cursor-pointer);
}
.hearts-match-btn:hover { background: rgb(var(--c-accent) / 0.28); }

.hearts-score {
  position: absolute;
  top: 6px;
  right: 8px;
  font-family: 'VT323', monospace;
  font-size: 14px;
  color: rgb(var(--c-fg) / 0.8);
  display: flex;
  flex-direction: column;
  gap: 2px;
  text-align: right;
  pointer-events: none;
}
`;

const styleSheet = new CSSStyleSheet();
styleSheet.replaceSync(APP_CSS);

const GAME_ID = "hearts";

export function create() {
  let handle = null;
  let win = null;
  let boardEl = null;
  let newBtn = null;
  let muteBtn = null;

  function isVisible() {
    const w = getSingletonWindow("hearts");
    return !!(w && !w.classList.contains("minimized"));
  }

  async function show() {
    const w = await mountWindow({
      app: "hearts",
      title: "Hearts",
      singleton: true,
      minimized: true,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/hearts/template.html", "tpl-hearts"),
      setup: wireUp,
    });
    showWindowGroup(w);
  }

  function hide() {
    const w = getSingletonWindow("hearts");
    if (w) hideWindowGroup(w);
  }

  function onQuit() {
    try {
      handle?.unmount?.();
    } catch {}
  }

  function makeCtx() {
    return {
      history: makeHistory(200),
      markDirty() {
        saveState();
      },
      onWin() {
        recordWin(GAME_ID);
      },
      onLose() {
        recordLoss(GAME_ID);
      },
      restore: getState(GAME_ID),
    };
  }

  function saveState() {
    if (!handle) return;
    try {
      setState(GAME_ID, handle.serialize());
    } catch (e) {
      console.warn("[hearts] serialize failed:", e);
    }
  }

  function refreshChrome() {
    if (muteBtn) {
      const ic = muteBtn.querySelector(".px-icon");
      if (ic) applyIconMaskStyle(/** @type {HTMLElement} */ (ic), isMuted() ? "volume-x" : "volume-2");
      muteBtn.setAttribute("aria-pressed", isMuted() ? "true" : "false");
    }
  }

  function onNewClick() {
    if (!handle) return;
    activateWindow(win);
    handle.newGame();
    saveState();
    sfx("deal");
  }

  function onMuteClick() {
    setMuted(!isMuted());
    refreshChrome();
  }

  function onKey(e) {
    if (isTextInput(e)) return false;
    if (e.metaKey || e.ctrlKey || e.altKey) return false;
    if (e.key === "n" || e.key === "N") {
      onNewClick();
      return true;
    }
    if (e.key === "m" || e.key === "M") {
      onMuteClick();
      return true;
    }
    return false;
  }

  function wireUp(mountedWin, root) {
    win = mountedWin;
    boardEl = /** @type {HTMLElement} */ (root.querySelector("#hearts-board"));
    newBtn = root.querySelector("#hearts-new");
    muteBtn = root.querySelector("#hearts-mute");

    const min =
      hearts.MIN_W && hearts.MIN_H ? { w: hearts.MIN_W, h: hearts.MIN_H } : { w: 720, h: 500 };
    boardEl.style.width = min.w + "px";
    boardEl.style.height = min.h + "px";

    tooltip(newBtn, "New game (N)");
    tooltip(muteBtn, "Mute (M)");

    newBtn.addEventListener("click", onNewClick);
    muteBtn.addEventListener("click", onMuteClick);
    win.setKeyHandler(onKey);

    handle = hearts.mount(boardEl, makeCtx());
    refreshChrome();
  }

  return { show, hide, isVisible, onQuit };
}
