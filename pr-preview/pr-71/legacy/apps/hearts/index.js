// Hearts — single-game windowed app. Thin shell around hearts.js (the
// game module formerly bundled into the multi-game Cards app). The game
// itself owns its own status/score/pass UI inside the board.

import { importCss } from "../../css-import.js";
import { tooltip } from "../../tooltip.js";
// Adopted into this window's shadow root by mountWindow (via the manifest's
// `styles`), not the global document — the window is isolated. Kept as a
// promise; resolveAppSheets awaits it.
const styleSheet = importCss(import.meta.url, "./style.css");

import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { activateWindow } from "../../windows.js";
import { isTextInput } from "../../keyboard.js";
import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { makeHistory } from "../../card-engine/history.js";
import { isMuted, setMuted, play as sfx } from "../../card-engine/sfx.js";
import { getState, setState, recordWin, recordLoss } from "../../card-engine/persist.js";

import * as hearts from "./hearts.js";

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
      body: () => loadTemplate("legacy/apps/hearts/template.html", "tpl-hearts"),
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
      if (ic) ic.className = "px-icon " + (isMuted() ? "px-volume-x" : "px-volume-2");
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
