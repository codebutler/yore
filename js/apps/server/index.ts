// Server — net-web's control panel (sdk/gui toolkit). Lifecycle-only; the
// sidebar/views UI and all subscriptions live in view.ts.

import { toolkitApp } from "../../gui-app.ts";
import { buildServerView, type ServerView } from "./view.ts";

export function create() {
  return toolkitApp<ServerView>(
    { app: "server", title: "Server", singleton: true, width: 720, height: 480 },
    (chrome) => buildServerView(chrome),
    { onQuit: (view) => view.dispose() },
  );
}
