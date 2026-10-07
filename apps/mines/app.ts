// Mines windowed entry. The game is composed from the shared toolkit shell
// and hosted by the semantic application Window.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildToyShell, makeWindowedHost } from "../../sdk/lib/toy-shell.ts";
import type {
  ToyGameHandle,
  ToyGameState,
  ToyHost,
} from "../../sdk/lib/toy-shell/internal/types.ts";
import { Icon, Spacer, Text, Button } from "../../sdk/gui/toolkit.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { createGame } from "./game.ts";

const TITLE = "Mines";
const APP_ID = "mines-app";

interface MinesWindow {
  host: ToyHost;
  game: ToyGameHandle | null;
  mine: Text;
  timer: Text;
  state: Text;
}

export function create(context: AppFactoryContext) {
  let app: ReturnType<typeof toolkitApp<MinesWindow>>;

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
    (window: Window): MinesWindow => {
      const { wrapper, toolbar, area, statusbar } = buildToyShell();
      const value = {} as MinesWindow;

      const restart = new Button("New Game").look("tool").onClick(() => value.game?.restart());
      toolbar.child(restart);

      const mine = stat("bomb");
      value.mine = mine.val;
      const timer = stat("clock");
      value.timer = timer.val;
      value.state = new Text().style("inline");
      statusbar.child(mine.widget).child(timer.widget).child(new Spacer()).child(value.state);
      window.child(wrapper);
      value.host = makeWindowedHost({
        area,
        win: window,
        pointerEvents: "auto",
        painter: new URL("./mines-worker.ts", import.meta.url),
      });
      value.game = null;
      return value;
    },
    {
      onShow(value) {
        if (!value.game) {
          value.game = createGame(value.host, {
            onState(state: ToyGameState) {
              value.mine.text(String(state.remaining).padStart(3, "0"));
              value.timer.text(String(state.seconds).padStart(3, "0"));
              value.state.text(
                state.phase === "won" ? "CLEARED" : state.phase === "lost" ? "BOOM" : "",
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

// A labelled statusbar stat: `<span class="mines-stat"><icon> <val></span>`.
function stat(icon: string): { widget: Text; val: Text } {
  const val = new Text("000").style("inline");
  const widget = new Text()
    .style("inline")
    .child(new Icon(icon))
    .child(new Text(" ").style("inline"))
    .child(val);
  // Keep the value's owning stat widget private to this module. The helper is
  // used only while constructing one semantic window below.
  return { widget, val };
}
