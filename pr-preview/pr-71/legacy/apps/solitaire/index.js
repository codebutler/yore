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

import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root by mountWindow (manifest `styles`),
// not the global document — the window is isolated.
const styleSheet = importCss(import.meta.url, "./style.css");

import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { activateWindow } from "../../windows.js";
import { isTextInput } from "../../keyboard.js";
import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { makeHistory } from "../../card-engine/history.js";
import { isMuted, setMuted, play as sfx } from "../../card-engine/sfx.js";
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
      body: () => loadTemplate("legacy/apps/solitaire/template.html", "tpl-solitaire"),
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
      if (ic) ic.className = "px-icon " + (isMuted() ? "px-volume-x" : "px-volume-2");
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
