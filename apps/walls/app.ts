// Walls windowed entry. The game is composed from the shared toolkit shell
// and hosted by the semantic application Window.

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

const TITLE = "Walls";
const APP_ID = "walls-app";

interface WallsWindow {
  host: ToyHost;
  game: ToyGameHandle | null;
  level: Text;
  coverage: Text;
  lives: Text;
  direction: Button;
}

export function create(context: AppFactoryContext) {
  let app: ReturnType<typeof toolkitApp<WallsWindow>>;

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
    (window: Window): WallsWindow => {
      const { wrapper, toolbar, area, statusbar } = buildToyShell();
      const value = {} as WallsWindow;

      const restart = new Button("New Game").look("tool").onClick(() => value.game?.restart());
      value.direction = new Button("DIR ↕")
        .look("tool")
        .tooltip("Toggle wall direction (Space)")
        .onClick(() => value.game?.toggleDirection?.());
      toolbar.child(restart).child(value.direction);

      value.level = new Text("LV 1").style("inline");
      value.coverage = new Text("0% / 75%").style("inline");
      value.lives = new Text("LIVES 3").style("inline");
      statusbar.child(value.level).child(value.coverage).child(new Spacer()).child(value.lives);
      window.child(wrapper);
      value.host = makeWindowedHost({
        area,
        win: window,
        pointerEvents: "auto",
        painter: new URL("./walls-worker.ts", import.meta.url),
      });
      value.game = null;
      return value;
    },
    {
      onShow(value) {
        if (!value.game) {
          value.game = createGame(value.host, {
            onState(state: ToyGameState) {
              value.level.text("LV " + state.level);
              value.coverage.text(state.coveragePct + "% / " + state.targetPct + "%");
              value.lives.text("LIVES " + state.lives);
              value.direction.text(state.direction === "v" ? "DIR ↕" : "DIR ↔");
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
