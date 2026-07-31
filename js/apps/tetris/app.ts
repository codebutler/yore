// Tetris windowed entry. Fixed-aspect 10x20 playfield + side panel with
// next/hold previews. No wallpaper twin — the fixed playfield doesn't
// translate to a fullscreen-with-window-obstacles mode the way
// Snake/Arkanoid/Mines do. SCORE/LINES/LEVEL live in yore-statusbar;
// piece previews stay on the canvas side panel.
//
// DOM-free (#627 Phase 3 §2): checked with the no-DOM lib by
// tsconfig.nodom.json. Not a toolkit app — it drives yore-window/toy-shell
// directly, same shape as the other toy games (see js/lib/toy-shell-types.ts
// for the shared host contract). Every window handle this file touches is
// opaque (`unknown`) — it never unwraps one itself.

import { mountWindow, getSingletonWindow } from "../../app-mount.ts";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.ts";
import { isWindowMinimized } from "../../window-manager/window-el.ts";
import { buildToyShell, makeWindowedHost } from "../../lib/toy-shell.ts";
import type { ToyGameHandle, ToyGameState, ToyHost } from "../../lib/toy-shell-types.ts";
import { importCss } from "../../css-import.ts";
import { createGame } from "./game.ts";
import * as musicRaw from "./audio.ts";
import { createEl, type El } from "../../../sdk/platform/dom.ts";

// tetris/audio.ts is a thin FluidSynth/MIDI client whose module scope touches
// the audio DOM — type the one small structural surface app.ts actually calls
// at this seam so app.ts stays DOM-free (the sanctioned .ts-seam pattern).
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
  let win: unknown = null;
  let host: ToyHost | null = null;
  let game: ToyGameHandle | null = null;
  let scoreEl: El | null = null;
  let linesEl: El | null = null;
  let levelEl: El | null = null;
  let pauseBtn: El | null = null;
  let musicBtn: El | null = null;
  let musicSyncId: ReturnType<typeof setInterval> | null = null;
  let mountPromise: Promise<void> | null = null;

  function isVisible(): boolean {
    const w = getSingletonWindow(APP_ID);
    return !!w && !isWindowMinimized(w);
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
    if (scoreEl) scoreEl.text("SCORE " + state.score);
    if (linesEl) linesEl.text("LINES " + state.lines);
    if (levelEl) levelEl.text("LEVEL " + state.level);
    if (pauseBtn) {
      pauseBtn.text(
        state.phase === "gameover" ? "New Game" : state.phase === "paused" ? "Resume" : "Pause",
      );
    }
  }

  function ensureMounted(): Promise<void> {
    if (!mountPromise) mountPromise = buildWindow();
    return mountPromise;
  }

  async function buildWindow(): Promise<void> {
    const { wrapper, toolbar, area, statusbar } = buildToyShell();

    const restartBtn = createEl("button");
    restartBtn.addClass("yore-toolbar-btn");
    restartBtn.text("New Game");
    restartBtn.attr("title", "Restart (R)");
    pauseBtn = createEl("button");
    pauseBtn.addClass("yore-toolbar-btn");
    pauseBtn.text("Pause");
    pauseBtn.attr("title", "Pause (P)");
    musicBtn = createEl("button");
    musicBtn.addClass("yore-toolbar-btn");
    musicBtn.addClass("yore-toolbar-btn--icon");
    musicBtn.attr("title", "Music (M)");
    const musicIcon = createEl("span");
    musicIcon.addClass("px-icon");
    musicIcon.addClass("px-music");
    musicBtn.append(musicIcon);
    toolbar.append(restartBtn);
    toolbar.append(pauseBtn);
    toolbar.append(musicBtn);

    scoreEl = createEl("span");
    scoreEl.text("SCORE 0");
    linesEl = createEl("span");
    linesEl.text("LINES 0");
    levelEl = createEl("span");
    levelEl.text("LEVEL 1");
    statusbar.append(scoreEl);
    statusbar.append(linesEl);
    statusbar.append(levelEl);

    win = await mountWindow({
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
    });
    // 10x20 playfield at ~22px cells + ~140px side panel + window chrome.

    restartBtn.on("click", () => game?.restart());
    pauseBtn.on("click", () => game?.togglePause?.());
    musicBtn.on("click", () => {
      music.toggle();
      syncMusicBtn();
    });

    function syncMusicBtn(): void {
      if (musicBtn) musicBtn.toggleClass("is-active", music.isOn());
    }
    // Re-sync periodically so M-key toggles + external player state
    // changes reflect on the button. Cheap enough that polling beats
    // wiring change events.
    musicSyncId = setInterval(syncMusicBtn, 500);
    syncMusicBtn();

    host = makeWindowedHost({ area, win, pointerEvents: "auto" });
  }

  return { show, hide, isVisible, onQuit };
}
