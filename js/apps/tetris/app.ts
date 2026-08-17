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
import { Span, ToolButton, signal } from "../../../sdk/gui/toolkit.ts";
import { createGame } from "./game.ts";
import * as musicRaw from "./audio.ts";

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

const TITLE = "Tetris";
const APP_ID = "tetris-app";

export function create() {
  let win: unknown = null;
  let host: ToyHost | null = null;
  let game: ToyGameHandle | null = null;
  let scoreEl: Span | null = null;
  let linesEl: Span | null = null;
  let levelEl: Span | null = null;
  let pauseBtn: ToolButton | null = null;
  let musicBtn: ToolButton | null = null;
  const musicActive = signal(false);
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

    const restartBtn = new ToolButton("New Game")
      .tooltip("Restart (R)")
      .onClick(() => game?.restart());
    pauseBtn = new ToolButton("Pause").tooltip("Pause (P)").onClick(() => game?.togglePause?.());
    musicBtn = new ToolButton()
      .icon("music")
      .tooltip("Music (M)")
      .bindActive(musicActive)
      .onClick(() => {
        music.toggle();
        syncMusicBtn();
      });
    toolbar.child(restartBtn).child(pauseBtn).child(musicBtn);

    scoreEl = new Span("SCORE 0");
    linesEl = new Span("LINES 0");
    levelEl = new Span("LEVEL 1");
    statusbar.child(scoreEl).child(linesEl).child(levelEl);

    win = await mountWindow({
      app: APP_ID,
      title: TITLE,
      singleton: true,
      minimized: true,
      isolated: true,
      minWidth: 320,
      minHeight: 460,
      width: 420,
      height: 560,
      body: wrapper,
    });
    // 10x20 playfield at ~22px cells + ~140px side panel + window chrome.

    function syncMusicBtn(): void {
      musicActive.set(music.isOn());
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
