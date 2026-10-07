// Chomp windowed entry. The game is composed from the shared toolkit shell
// and hosted by the semantic application Window.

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

const TITLE = "Chomp";
const APP_ID = "chomp-app";

interface ChompWindow {
  host: ToyHost;
  game: ToyGameHandle | null;
  score: Text;
  pause: Button;
}

export function create(context: AppFactoryContext) {
  let app: ReturnType<typeof toolkitApp<ChompWindow>>;

  app = toolkitApp(
    context,
    {
      app: APP_ID,
      title: TITLE,
      singleton: true,
      minimized: true,
      minWidth: 320,
      minHeight: 280,
      width: 640,
      height: 480,
    },
    (window: Window): ChompWindow => {
      const { wrapper, toolbar, area, statusbar } = buildToyShell();
      const value = {} as ChompWindow;

      const restart = new Button("New Game").look("tool").onClick(() => value.game?.restart());
      value.pause = new Button("Pause").look("tool").onClick(() => value.game?.togglePause?.());
      toolbar.child(restart).child(value.pause);

      value.score = new Text("0 / 0").style("inline");
      statusbar.child(value.score);
      window.child(wrapper);
      value.host = makeWindowedHost({
        area,
        win: window,
        pointerEvents: "none",
        painter: new URL("./chomp-worker.ts", import.meta.url),
      });
      value.game = null;
      return value;
    },
    {
      onShow(value) {
        if (!value.game) {
          value.game = createGame(value.host, {
            onState(state: ToyGameState) {
              value.score.text(state.score + " / " + state.total);
              value.pause.text(
                state.phase === "won"
                  ? "Play Again"
                  : state.phase === "gameover"
                    ? "New Game"
                    : state.paused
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
