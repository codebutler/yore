// Solitaire — classic patience card games (Klondike, FreeCell, Spider,
// Pyramid). The app is a single windowed shell with a menu strip that
// swaps which game is currently mounted in the board area. Hearts is a
// trick-taking game and lives in its own app.
//
// Each game module exports a mount(boardEl, ctx) function returning a
// handle with { unmount, newGame, undo, serialize, canUndo, minSize,
// setDifficulty?, getDifficulty? }. index.js owns: menu wiring, keyboard
// shortcuts, undo/persist/mute integration, and the difficulty selector
// (visible only when Spider is active).

import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { activateWindow } from "../../windows.js";
import { isTextInput } from "../../keyboard.js";
import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { makeHistory } from "../../card-engine/history.js";
import { isMuted, setMuted, play as sfx } from "../../card-engine/sfx.js";
import { applyIconMaskStyle } from "../../lib/pc-ui-recipes/icon.js";
import {
  getMeta,
  setMeta,
  getState,
  setState,
  recordWin,
  recordLoss,
} from "../../card-engine/persist.js";

import * as klondike from "./games/klondike.js";
import * as freecell from "./games/freecell.js";
import * as spider from "./games/spider.js";
import * as pyramid from "./games/pyramid.js";

// Body content styles, adopted into the window's shadow root by mountWindow
// (manifest `styles`) — the window is isolated. Inlined from the former
// js/apps/solitaire/style.css; the file was deleted in the Phase 2 sweep.
// Lean retro / Windows-Entertainment-Pack aesthetic. Felt table uses an
// accent-tinted gradient so it works in both light and dark themes.
// All rules scoped to the Solitaire window so generic names like .card
// and .pile can't bleed out — historically .card here clashed with the
// timeline's .timeline-item.card combo and absolute-positioned every
// timeline entry. (Isolation now enforces that automatically.)
const APP_CSS = `
  .solitaire-app {
    display: flex;
    flex-direction: column;
    font-family: 'VT323', monospace;
    /* Felt extends to the whole window — without this the board's natural
       height leaves a white strip below it on phones / short windows. */
    background:
      radial-gradient(circle at 30% 20%, rgb(var(--c-accent) / 0.08), transparent 60%),
      radial-gradient(circle at 70% 80%, rgb(var(--c-accent) / 0.10), transparent 55%),
      rgb(var(--c-accent) / 0.05);
  }

  /* ── Menu strip ─────────────────────────────────────────────────────── */
  .solitaire-menu {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 6px 8px;
    border-bottom: 1px solid rgb(var(--c-accent) / 0.3);
    background: rgb(var(--c-accent) / 0.06);
    flex: 0 0 auto;
  }
  .solitaire-menu button {
    font-family: 'VT323', monospace;
    font-size: 16px;
    padding: 4px 10px;
    border: 1px solid rgb(var(--c-accent) / 0.4);
    background: var(--bg-button);
    color: rgb(var(--c-fg) / 0.9);
    cursor: var(--cursor-pointer);
    line-height: 1;
  }
  .solitaire-menu button:hover:not(:disabled) { background: rgb(var(--c-accent) / 0.12); }
  .solitaire-menu button:active:not(:disabled) { background: rgb(var(--c-accent) / 0.22); }
  .solitaire-menu button:disabled { opacity: 0.45; cursor: var(--cursor-default); }
  .solitaire-menu button.is-active {
    background: rgb(var(--c-accent) / 0.22);
    color: rgb(var(--c-fg));
    font-weight: 600;
  }
  .solitaire-menu-spacer { flex: 1 1 auto; }

  /* ── Felt board ─────────────────────────────────────────────────────── */
  /* Felt background lives on .solitaire-app so it fills the full window
     even when the board's natural height is shorter. */
  .solitaire-board {
    position: relative;
    flex: 0 0 auto;
    overflow: hidden;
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
  .pile.pile-hand { border: none; background: transparent; }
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
    /* Touch: suppress page scroll/zoom when interacting with cards so
       drag is not interrupted on mobile. The board itself can still
       scroll if it ever overflows; only cards consume the gesture. */
    touch-action: none;
  }
  .solitaire-board .pile { touch-action: none; }
  .card.red    { color: #b8202a; }
  .card.black  { color: #0d0f1a; }
  .card.dragging { box-shadow: 0 6px 14px rgb(0 0 0 / 0.35); cursor: var(--cursor-grabbing); }
  .card.selected { outline: 2px solid rgb(var(--c-accent) / 1); outline-offset: 1px; }
  .card.covered { cursor: var(--cursor-default); }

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

  /* Card back — cross-hatched diamond, Windows-Solitaire vibe */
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

  /* ── Resume toast ───────────────────────────────────────────────────── */
  .solitaire-toast {
    position: absolute;
    top: 50px;
    left: 50%;
    transform: translateX(-50%);
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 6px 12px;
    background: rgb(var(--c-accent) / 0.95);
    color: var(--bg-window);
    font-family: 'VT323', monospace;
    font-size: 15px;
    border-radius: 4px;
    box-shadow: 0 4px 12px rgb(0 0 0 / 0.3);
    z-index: 800;
    animation: solitaire-toast-in 0.22s ease-out;
  }
  .solitaire-toast-btn {
    font-family: inherit;
    font-size: inherit;
    color: var(--bg-window);
    background: transparent;
    border: 1px solid currentColor;
    padding: 2px 8px;
    cursor: var(--cursor-pointer);
  }
  .solitaire-toast-btn:hover { background: rgb(255 255 255 / 0.18); }

  /* ── Stats popover ──────────────────────────────────────────────────── */
  .solitaire-stats-panel {
    position: absolute;
    top: 38px;
    right: 8px;
    z-index: 1000;
    min-width: 200px;
    padding: 8px 10px;
    background: var(--bg-window);
    border: 1px solid rgb(var(--c-accent) / 0.4);
    box-shadow: 0 4px 12px rgb(0 0 0 / 0.25);
    font-family: 'VT323', monospace;
    font-size: 15px;
    color: rgb(var(--c-fg));
  }
  .solitaire-stats-title {
    font-size: 13px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: rgb(var(--c-fg) / 0.7);
    margin-bottom: 4px;
  }
  .solitaire-stats-row {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    padding: 2px 0;
  }
  .solitaire-stats-name { color: rgb(var(--c-fg) / 0.85); }
  .solitaire-stats-val  { color: rgb(var(--c-fg)); font-feature-settings: "tnum"; }

  /* ── Pyramid-specific overlay ───────────────────────────────────────── */
  .pyramid-status {
    font-family: 'VT323', monospace;
    font-size: 18px;
    color: rgb(var(--c-fg) / 0.9);
    pointer-events: none;
  }

@keyframes solitaire-toast-in {
  from { opacity: 0; transform: translateX(-50%) translateY(-6px); }
  to   { opacity: 1; transform: translateX(-50%) translateY(0); }
}
`;

const styleSheet = new CSSStyleSheet();
styleSheet.replaceSync(APP_CSS);

const GAMES = {
  klondike,
  freecell,
  spider,
  pyramid,
};
const GAME_ORDER = ["klondike", "freecell", "spider", "pyramid"];

const GAME_LABELS = {
  klondike: "Klondike",
  freecell: "FreeCell",
  spider: "Spider",
  pyramid: "Pyramid",
};

export function create() {
  let activeGameId = null;
  let activeHandle = null;
  let boardEl = null;
  let menuEl = null;
  let undoBtn = null;
  let muteBtn = null;
  let diffBtn = null;
  let statsBtn = null;
  let statsPanel = null;
  let win = null;
  let bodyRoot = null; // window's shadow root (content lives here)
  let resumeToast = null;
  let resumeToastTimer = null;

  function solitaireWin() {
    return getSingletonWindow("solitaire");
  }

  function isVisible() {
    const w = solitaireWin();
    return !!(w && !w.classList.contains("minimized"));
  }

  async function show() {
    const w = await mountWindow({
      app: "solitaire",
      title: "Solitaire",
      singleton: true,
      minimized: true,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/solitaire/template.html", "tpl-solitaire"),
      setup: wireUp,
    });
    showWindowGroup(w);
  }

  function hide() {
    const w = solitaireWin();
    if (w) hideWindowGroup(w);
  }

  function onQuit() {
    try {
      activeHandle?.unmount?.();
    } catch {}
    activeHandle = null;
    activeGameId = null;
    win = boardEl = menuEl = undoBtn = muteBtn = diffBtn = statsBtn = statsPanel = null;
  }

  function makeCtx(gameId) {
    return {
      history: makeHistory(200),
      markDirty() {
        saveActive();
        refreshChrome();
      },
      onWin() {
        recordWin(gameId);
        refreshStats();
      },
      onLose() {
        recordLoss(gameId);
        refreshStats();
      },
      restore: getState(gameId),
    };
  }

  function saveActive() {
    if (!activeHandle || !activeGameId) return;
    try {
      const state = activeHandle.serialize();
      setState(activeGameId, state);
    } catch (e) {
      // Don't let a serialize error break play
      console.warn("[solitaire] serialize failed:", e);
    }
  }

  function refreshChrome() {
    if (!undoBtn) return;
    undoBtn.disabled = !(activeHandle && activeHandle.canUndo && activeHandle.canUndo());
    // Spider difficulty button visibility
    if (diffBtn) {
      if (activeGameId === "spider" && activeHandle?.getDifficulty) {
        diffBtn.hidden = false;
        const d = activeHandle.getDifficulty();
        diffBtn.textContent = d === 1 ? "1 Suit" : d === 2 ? "2 Suit" : "4 Suit";
      } else {
        diffBtn.hidden = true;
      }
    }
    // Mute icon
    if (muteBtn) {
      const ic = muteBtn.querySelector(".px-icon");
      if (ic) applyIconMaskStyle(/** @type {HTMLElement} */ (ic), isMuted() ? "volume-x" : "volume-2");
      muteBtn.setAttribute("aria-pressed", isMuted() ? "true" : "false");
    }
    // Active menu button highlight
    if (menuEl) {
      for (const b of menuEl.querySelectorAll("button[data-game]")) {
        b.classList.toggle("is-active", b.dataset.game === activeGameId);
      }
    }
  }

  function loadGame(gameId) {
    if (!GAMES[gameId]) return;
    if (activeHandle) {
      try {
        activeHandle.unmount();
      } catch {}
      activeHandle = null;
    }
    activeGameId = gameId;
    setMeta({ lastGame: gameId });
    const mod = GAMES[gameId];
    const min = mod.MIN_W && mod.MIN_H ? { w: mod.MIN_W, h: mod.MIN_H } : { w: 600, h: 460 };
    boardEl.style.width = min.w + "px";
    boardEl.style.height = min.h + "px";
    const ctx = makeCtx(gameId);
    const wasRestored = !!ctx.restore;
    activeHandle = mod.mount(boardEl, ctx);
    if (wasRestored) showResumeToast();
    refreshChrome();
  }

  function showResumeToast() {
    if (resumeToast) {
      resumeToast.remove();
      resumeToast = null;
    }
    if (resumeToastTimer) {
      clearTimeout(resumeToastTimer);
      resumeToastTimer = null;
    }
    resumeToast = document.createElement("div");
    resumeToast.className = "solitaire-toast";
    const txt = document.createElement("span");
    txt.textContent = "Resumed last game · ";
    const btn = document.createElement("button");
    btn.className = "solitaire-toast-btn";
    btn.textContent = "New deal";
    btn.addEventListener("click", () => {
      dismissResumeToast();
      if (activeHandle) {
        activeHandle.newGame();
        saveActive();
        refreshChrome();
      }
    });
    resumeToast.appendChild(txt);
    resumeToast.appendChild(btn);
    bodyRoot.appendChild(resumeToast);
    resumeToastTimer = setTimeout(dismissResumeToast, 5000);
  }
  function dismissResumeToast() {
    if (resumeToastTimer) {
      clearTimeout(resumeToastTimer);
      resumeToastTimer = null;
    }
    if (resumeToast) {
      resumeToast.remove();
      resumeToast = null;
    }
  }

  function onMenuClick(e) {
    const btn = e.target.closest("button[data-game]");
    if (!btn) return;
    activateWindow(win);
    if (btn.dataset.game === activeGameId) return;
    dismissResumeToast();
    saveActive();
    loadGame(btn.dataset.game);
  }

  function onNewClick() {
    if (!activeHandle) return;
    activateWindow(win);
    dismissResumeToast();
    activeHandle.newGame();
    saveActive();
    refreshChrome();
    sfx("deal");
  }

  function onUndoClick() {
    if (!activeHandle) return;
    activateWindow(win);
    if (activeHandle.undo && activeHandle.undo()) {
      saveActive();
      refreshChrome();
    }
  }

  function onMuteClick() {
    setMuted(!isMuted());
    refreshChrome();
  }

  function refreshStats() {
    if (!statsPanel || statsPanel.hidden) return;
    renderStatsPanel();
  }

  function renderStatsPanel() {
    const meta = getMeta();
    const stats = meta.stats || {};
    statsPanel.replaceChildren();
    const title = document.createElement("div");
    title.className = "solitaire-stats-title";
    title.textContent = "Lifetime stats";
    statsPanel.appendChild(title);
    for (const id of GAME_ORDER) {
      const s = stats[id] || { wins: 0, losses: 0, currentStreak: 0, bestStreak: 0 };
      const row = document.createElement("div");
      row.className = "solitaire-stats-row";
      const name = document.createElement("span");
      name.className = "solitaire-stats-name";
      name.textContent = GAME_LABELS[id];
      const val = document.createElement("span");
      val.className = "solitaire-stats-val";
      const streak = s.currentStreak > 0 ? ` · streak ${s.currentStreak}` : "";
      val.textContent = `${s.wins}W / ${s.losses}L${streak}`;
      row.appendChild(name);
      row.appendChild(val);
      statsPanel.appendChild(row);
    }
  }

  function onStatsClick(_e) {
    if (!statsPanel) return;
    if (statsPanel.hidden) {
      renderStatsPanel();
      statsPanel.hidden = false;
      // Dismiss on next outside-click
      setTimeout(() => {
        const off = (ev) => {
          // ev.target retargets to the shadow host at the document level, so
          // walk the composed path to test for clicks inside the panel/button.
          const path = ev.composedPath();
          if (path.includes(statsPanel) || path.includes(statsBtn)) return;
          statsPanel.hidden = true;
          document.removeEventListener("pointerdown", off, true);
        };
        document.addEventListener("pointerdown", off, true);
      }, 0);
    } else {
      statsPanel.hidden = true;
    }
  }

  function onDiffClick() {
    if (activeGameId !== "spider" || !activeHandle?.setDifficulty) return;
    const cur = activeHandle.getDifficulty();
    const next = cur === 1 ? 2 : cur === 2 ? 4 : 1;
    activeHandle.setDifficulty(next);
    saveActive();
    refreshChrome();
  }

  function onKey(e) {
    if (isTextInput(e)) return false;
    if (e.key === "n" || e.key === "N") {
      if (e.metaKey || e.ctrlKey || e.altKey) return false;
      onNewClick();
      return true;
    }
    if ((e.key === "z" || e.key === "Z") && (e.metaKey || e.ctrlKey)) {
      onUndoClick();
      return true;
    }
    if (e.key === "m" || e.key === "M") {
      if (e.metaKey || e.ctrlKey || e.altKey) return false;
      onMuteClick();
      return true;
    }
    if (e.key >= "1" && e.key <= "4") {
      if (e.metaKey || e.ctrlKey || e.altKey) return false;
      const idx = parseInt(e.key, 10) - 1;
      const id = GAME_ORDER[idx];
      if (id && id !== activeGameId) {
        saveActive();
        loadGame(id);
      }
      return true;
    }
    return false;
  }

  function wireUp(mountedWin, root) {
    win = mountedWin;
    bodyRoot = root;
    boardEl = root.querySelector("#solitaire-board");
    menuEl = root.querySelector(".solitaire-menu");
    undoBtn = root.querySelector("#solitaire-undo");
    muteBtn = root.querySelector("#solitaire-mute");
    diffBtn = root.querySelector("#solitaire-difficulty");
    statsBtn = root.querySelector("#solitaire-stats");
    const newBtn = root.querySelector("#solitaire-new");

    // Stats popover floats below the menu strip. Hidden until requested.
    // Appended into the shadow root (not the window) so the app's adopted
    // styles reach it and it sits inside the body.
    statsPanel = document.createElement("div");
    statsPanel.className = "solitaire-stats-panel";
    statsPanel.hidden = true;
    root.appendChild(statsPanel);

    menuEl.addEventListener("click", onMenuClick);
    newBtn.addEventListener("click", onNewClick);
    undoBtn.addEventListener("click", onUndoClick);
    muteBtn.addEventListener("click", onMuteClick);
    diffBtn.addEventListener("click", onDiffClick);
    statsBtn.addEventListener("click", onStatsClick);

    win.setKeyHandler(onKey);

    // Boot the last-played game (or default to Klondike)
    const meta = getMeta();
    loadGame(meta.lastGame in GAMES ? meta.lastGame : "klondike");
  }

  return { show, hide, isVisible, onQuit };
}
