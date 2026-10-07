// Asteroids windowed entry. The vector game is composed from the shared
// toolkit shell and hosted by the semantic application Window.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildToyShell, makeWindowedHost } from "../../sdk/lib/toy-shell.ts";
import type {
  ToyGameHandle,
  ToyGameState,
  ToyHost,
} from "../../sdk/lib/toy-shell/internal/types.ts";
import { Spacer, Text, Button } from "../../sdk/gui/toolkit.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { createGame } from "./game.ts";

const TITLE = "Asteroids";
const APP_ID = "asteroids-app";

interface AsteroidsWindow {
  host: ToyHost;
  game: ToyGameHandle | null;
  score: Text;
  lives: Text;
  level: Text;
  pause: Button;
}

export function create(context: AppFactoryContext) {
  let app: ReturnType<typeof toolkitApp<AsteroidsWindow>>;

  app = toolkitApp(
    context,
    {
      app: APP_ID,
      title: TITLE,
      singleton: true,
      minimized: true,
      minWidth: 380,
      minHeight: 360,
      width: 640,
      height: 480,
    },
    (window: Window): AsteroidsWindow => {
      const { wrapper, toolbar, area, statusbar } = buildToyShell();
      const value = {} as AsteroidsWindow;

      const restart = new Button("New Game").look("tool").onClick(() => value.game?.restart());
      value.pause = new Button("Pause")
        .look("tool")
        .tooltip("Pause (P)")
        .onClick(() => value.game?.togglePause?.());
      toolbar.child(restart).child(value.pause);

      value.score = new Text("SCORE 00000").style("inline");
      value.lives = new Text("LIVES 3").style("inline");
      value.level = new Text("LEVEL 1").style("inline");
      statusbar.child(value.score).child(value.lives).child(new Spacer()).child(value.level);
      window.child(wrapper);
      value.host = makeWindowedHost({
        area,
        win: window,
        pointerEvents: "auto",
        painter: new URL("./asteroids-worker.ts", import.meta.url),
      });
      value.game = null;
      return value;
    },
    {
      onShow(value) {
        if (!value.game) {
          value.game = createGame(value.host, {
            onState(state: ToyGameState) {
              value.score.text("SCORE " + String(state.score).padStart(5, "0"));
              value.lives.text("LIVES " + state.lives);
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
        value.host.requestQuit = () => app.hide();
      },
      onQuit(value) {
        value.game?.destroy();
        value.game = null;
        value.host.teardown();
      },
    },
  );
  return app;
}
