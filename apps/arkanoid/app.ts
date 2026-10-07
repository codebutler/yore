// Arkanoid windowed entry. The game is composed from the shared toolkit
// shell and hosted by the semantic application Window.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildToyShell, makeWindowedHost } from "../../sdk/lib/toy-shell.ts";
import type {
  ToyGameHandle,
  ToyGameState,
  ToyHost,
} from "../../sdk/lib/toy-shell/internal/types.ts";
import { Text, Button } from "../../sdk/gui/toolkit.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { createGame } from "./game.ts";

const TITLE = "Arkanoid";
const APP_ID = "arkanoid-app";

interface ArkanoidWindow {
  host: ToyHost;
  game: ToyGameHandle | null;
  score: Text;
  pause: Button;
}

export function create(context: AppFactoryContext) {
  let app: ReturnType<typeof toolkitApp<ArkanoidWindow>>;

  app = toolkitApp(
    context,
    {
      app: APP_ID,
      title: TITLE,
      singleton: true,
      minimized: true,
      minWidth: 360,
      minHeight: 320,
      width: 640,
      height: 480,
    },
    (window: Window): ArkanoidWindow => {
      const { wrapper, toolbar, area, statusbar } = buildToyShell();
      const value = {} as ArkanoidWindow;

      const restart = new Button("New Game").look("tool").onClick(() => value.game?.restart());
      value.pause = new Button("Pause").look("tool").onClick(() => value.game?.togglePause?.());
      toolbar.child(restart).child(value.pause);

      value.score = new Text("SCORE 0").style("inline");
      statusbar.child(value.score);
      window.child(wrapper);
      value.host = makeWindowedHost({
        area,
        win: window,
        pointerEvents: "auto",
        painter: new URL("./arkanoid-worker.ts", import.meta.url),
      });
      value.game = null;
      return value;
    },
    {
      onShow(value) {
        if (!value.game) {
          value.game = createGame(value.host, {
            bricks: true,
            onState(state: ToyGameState) {
              value.score.text("SCORE " + state.score);
              value.pause.text(
                state.phase === "gameover" ? "New Game" : state.paused ? "Resume" : "Pause",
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
