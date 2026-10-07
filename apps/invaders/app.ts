// Invaders windowed entry. The game is composed from the shared toolkit
// shell and hosted by the semantic application Window.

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

const TITLE = "Invaders";
const APP_ID = "invaders-app";

interface InvadersWindow {
  host: ToyHost;
  game: ToyGameHandle | null;
  score: Text;
  lives: Text;
}

export function create(context: AppFactoryContext) {
  let app: ReturnType<typeof toolkitApp<InvadersWindow>>;

  app = toolkitApp(
    context,
    {
      app: APP_ID,
      title: TITLE,
      singleton: true,
      minimized: true,
      minWidth: 360,
      minHeight: 360,
      width: 640,
      height: 480,
    },
    (window: Window): InvadersWindow => {
      const { wrapper, toolbar, area, statusbar } = buildToyShell();
      const value = {} as InvadersWindow;

      const restart = new Button("New Game").look("tool").onClick(() => value.game?.restart());
      toolbar.child(restart);

      value.score = new Text("SCORE 0").style("inline");
      value.lives = new Text("LIVES 3").style("inline");
      statusbar.child(value.score).child(new Spacer()).child(value.lives);
      window.child(wrapper);
      value.host = makeWindowedHost({
        area,
        win: window,
        pointerEvents: "auto",
        painter: new URL("./invaders-worker.ts", import.meta.url),
      });
      value.game = null;
      return value;
    },
    {
      onShow(value) {
        if (!value.game) {
          value.game = createGame(value.host, {
            onState(state: ToyGameState) {
              value.score.text("SCORE " + state.score);
              value.lives.text("LIVES " + state.lives);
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
