// Tetris windowed entry. Fixed-aspect 10x20 playfield + side panel with
// next/hold previews. No wallpaper twin — the fixed playfield doesn't
// translate to a fullscreen-with-window-obstacles mode the way
// Snake/Arkanoid/Mines do. SCORE/LINES/LEVEL live in cb-statusbar;
// piece previews stay on the canvas side panel.
//
// DOM-typed driver: checked with the real `dom` lib by tsconfig.drivers.json
// (whose `files` list also exempts it from the no-DOM gate), zero `any`. Not
// a toolkit app — it drives cb-window/toy-shell directly, same shape as the
// other 7 toy games (see js/lib/toy-shell-types.ts for the shared cast seam).

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import * as ToyShellRaw from "../../lib/toy-shell.ts";
import type {
  CreateGameFn,
  ToyGameHandle,
  ToyGameState,
  ToyHost,
  ToyShellModule,
} from "../../lib/toy-shell-types.ts";
import { importCss } from "../../css-import.js";
import { createGame as createGameRaw } from "./game.ts";
import * as musicRaw from "./audio.ts";

const ToyShell = ToyShellRaw as unknown as ToyShellModule;
const createGame = createGameRaw as unknown as CreateGameFn;

// tetris/audio.js is an untyped .js leaf (thin FluidSynth/MIDI client) — cast
// the one small structural surface app.ts actually calls at this seam.
interface TetrisMusicModule {
  preload(): Promise<unknown>;
  stop(): void;
  toggle(): void;
  isOn(): boolean;
}
const music = musicRaw as unknown as TetrisMusicModule;

// The window is isolated (shadow-DOM), so the global `.toy-shell` layout CSS
// that buildToyShell adopts into `document` doesn't reach the shadow root.
// Adopt the same sheet into the root via the `styles` manifest field —
// importCss is per-URL cached, so this shares the one sheet, no duplication.
const shellStyleSheet = importCss(import.meta.url, "../../lib/toy-shell.css");

const TITLE = "Tetris";
const APP_ID = "tetris-app";

export function create() {
  let win: HTMLElement | null = null;
  let host: ToyHost | null = null;
  let game: ToyGameHandle | null = null;
  let scoreEl: HTMLElement | null = null;
  let linesEl: HTMLElement | null = null;
  let levelEl: HTMLElement | null = null;
  let pauseBtn: HTMLButtonElement | null = null;
  let musicBtn: HTMLButtonElement | null = null;
  let musicSyncId: ReturnType<typeof setInterval> | null = null;
  let mountPromise: Promise<void> | null = null;

  function isVisible(): boolean {
    const w = getSingletonWindow(APP_ID) as unknown as HTMLElement | null;
    return !!(w && !w.classList.contains("minimized"));
  }

  async function show(): Promise<void> {
    await ensureMounted();
    showWindowGroup(win);
    if (!game && host) {
      game = createGame(host, { onState: applyState });
      host.requestQuit = () => hide();
    }
    // Kick the synth + soundfont + MIDI load off in the background so
    // hitting the music button feels instant. Best-effort — failures
    // surface only when the user actually toggles music on.
    music.preload().catch(() => {
      /* logged inside preload */
    });
  }

  function hide(): void {
    // Cut music as soon as the user closes/minimizes — game.destroy() also
    // calls music.dispose(), but hide() doesn't trigger destroy (windows can
    // come back via showWindowGroup), so without this the theme keeps
    // playing in the background until maybeQuit eventually fires.
    music.stop();
    if (win) hideWindowGroup(win);
  }

  function onQuit(): void {
    music.stop();
    if (musicSyncId) {
      clearInterval(musicSyncId);
      musicSyncId = null;
    }
    if (game) {
      game.destroy();
      game = null;
    }
    if (host) {
      host.teardown();
      host = null;
    }
    win = null;
    scoreEl = linesEl = levelEl = pauseBtn = musicBtn = null;
    mountPromise = null;
  }

  function applyState(state: ToyGameState): void {
    if (scoreEl) scoreEl.textContent = "SCORE " + state.score;
    if (linesEl) linesEl.textContent = "LINES " + state.lines;
    if (levelEl) levelEl.textContent = "LEVEL " + state.level;
    if (pauseBtn) {
      pauseBtn.textContent =
        state.phase === "gameover" ? "New Game" : state.phase === "paused" ? "Resume" : "Pause";
    }
  }

  function ensureMounted(): Promise<void> {
    if (!mountPromise) mountPromise = buildWindow();
    return mountPromise;
  }

  async function buildWindow(): Promise<void> {
    const { wrapper, toolbar, area, statusbar } = ToyShell.buildToyShell();

    const restartBtn = document.createElement("button");
    restartBtn.className = "cb-toolbar-btn";
    restartBtn.textContent = "New Game";
    restartBtn.title = "Restart (R)";
    pauseBtn = document.createElement("button");
    pauseBtn.className = "cb-toolbar-btn";
    pauseBtn.textContent = "Pause";
    pauseBtn.title = "Pause (P)";
    musicBtn = document.createElement("button");
    musicBtn.className = "cb-toolbar-btn cb-toolbar-btn--icon";
    musicBtn.title = "Music (M)";
    const musicIcon = document.createElement("span");
    musicIcon.className = "px-icon px-music";
    musicBtn.appendChild(musicIcon);
    toolbar.append(restartBtn, pauseBtn, musicBtn);

    scoreEl = document.createElement("span");
    scoreEl.textContent = "SCORE 0";
    linesEl = document.createElement("span");
    linesEl.textContent = "LINES 0";
    levelEl = document.createElement("span");
    levelEl.textContent = "LEVEL 1";
    statusbar.append(scoreEl, linesEl, levelEl);

    win = (await mountWindow({
      app: APP_ID,
      title: TITLE,
      singleton: true,
      minimized: true,
      isolated: true,
      styles: [shellStyleSheet],
      minWidth: 320,
      minHeight: 460,
      width: 420,
      height: 560,
      body: wrapper,
    })) as unknown as HTMLElement;
    // 10x20 playfield at ~22px cells + ~140px side panel + window chrome.

    restartBtn.addEventListener("click", () => game?.restart());
    pauseBtn.addEventListener("click", () => game?.togglePause?.());
    musicBtn.addEventListener("click", () => {
      music.toggle();
      syncMusicBtn();
    });

    function syncMusicBtn(): void {
      if (musicBtn) musicBtn.classList.toggle("is-active", music.isOn());
    }
    // Re-sync periodically so M-key toggles + external player state
    // changes reflect on the button. Cheap enough that polling beats
    // wiring change events.
    musicSyncId = setInterval(syncMusicBtn, 500);
    syncMusicBtn();

    host = ToyShell.makeWindowedHost({ root: area, win, pointerEvents: "auto" });
  }

  return { show, hide, isVisible, onQuit };
}
