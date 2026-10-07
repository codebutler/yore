// Tetris windowed entry. The fixed-aspect playfield and side panel are
// composed from the shared toolkit shell and semantic application Window.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildToyShell, makeWindowedHost } from "../../sdk/lib/toy-shell.ts";
import type {
  ToyGameHandle,
  ToyGameState,
  ToyHost,
} from "../../sdk/lib/toy-shell/internal/types.ts";
import { signal, Text, Button } from "../../sdk/gui/toolkit.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { createGame } from "./game.ts";
import * as musicRaw from "./audio.ts";

interface TetrisMusicModule {
  preload(): Promise<unknown>;
  stop(): void;
  toggle(): void;
  isOn(): boolean;
}
const music = musicRaw as unknown as TetrisMusicModule;

const TITLE = "Tetris";
const APP_ID = "tetris-app";

interface TetrisWindow {
  host: ToyHost;
  game: ToyGameHandle | null;
  score: Text;
  lines: Text;
  level: Text;
  pause: Button;
  musicActive: { get(): boolean; set(value: boolean): void };
  musicSyncId: ReturnType<typeof setInterval> | null;
}

export function create(context: AppFactoryContext) {
  let app: ReturnType<typeof toolkitApp<TetrisWindow>>;

  app = toolkitApp(
    context,
    {
      app: APP_ID,
      title: TITLE,
      singleton: true,
      minimized: true,
      minWidth: 320,
      minHeight: 460,
      width: 420,
      height: 560,
    },
    (window: Window): TetrisWindow => {
      const { wrapper, toolbar, area, statusbar } = buildToyShell();
      const value = {} as TetrisWindow;
      value.musicActive = signal(false);
      value.musicSyncId = null;

      const restart = new Button("New Game")
        .look("tool")
        .tooltip("Restart (R)")
        .onClick(() => value.game?.restart());
      value.pause = new Button("Pause")
        .look("tool")
        .tooltip("Pause (P)")
        .onClick(() => value.game?.togglePause?.());
      const syncMusic = () => value.musicActive.set(music.isOn());
      const musicButton = new Button()
        .look("tool")
        .icon("music")
        .tooltip("Music (M)")
        .bindPressed(value.musicActive)
        .onClick(() => {
          music.toggle();
          syncMusic();
        });
      toolbar.child(restart).child(value.pause).child(musicButton);

      value.score = new Text("SCORE 0").style("inline");
      value.lines = new Text("LINES 0").style("inline");
      value.level = new Text("LEVEL 1").style("inline");
      statusbar.child(value.score).child(value.lines).child(value.level);
      window.child(wrapper);
      value.host = makeWindowedHost({
        area,
        win: window,
        pointerEvents: "auto",
        painter: new URL("./tetris-worker.ts", import.meta.url),
      });
      value.game = null;
      value.musicSyncId = setInterval(syncMusic, 500);
      syncMusic();
      return value;
    },
    {
      onShow(value) {
        if (!value.game) {
          value.game = createGame(value.host, {
            onState(state: ToyGameState) {
              value.score.text("SCORE " + state.score);
              value.lines.text("LINES " + state.lines);
              value.level.text("LEVEL " + state.level);
              value.pause.text(
                state.phase === "gameover"
                  ? "New Game"
                  : state.phase === "paused"
                    ? "Resume"
                    : "Pause",
              );
            },
          });
        }
        void music.preload().catch(() => {
          /* logged inside preload */
        });
        value.host.requestQuit = () => app.hide();
      },
      onHide() {
        music.stop();
      },
      onQuit(value) {
        music.stop();
        if (value.musicSyncId) clearInterval(value.musicSyncId);
        value.musicSyncId = null;
        value.game?.destroy();
        value.game = null;
        value.host.teardown();
      },
    },
  );
  return app;
}
