// settings-yorenet — lifecycle; UI in ./view.ts

import { toolkitApp } from "../../gui-app.ts";
import { buildYoreNetSettingsView, type YoreNetSettingsView } from "./view.ts";

export function create() {
  const app = toolkitApp<YoreNetSettingsView>(
    {
      app: "settings-yorenet",
      title: "YoreNet",
      label: "YoreNet",
      singleton: true,
      minimized: true,
      utility: true,
      noMinimize: true,
      noMaximize: true,
      noResize: true,
      width: 480,
      height: 520,
    },
    (chrome) => buildYoreNetSettingsView(chrome),
    {
      onShow: (view) => view.refresh(),
      onQuit: (view) => view.dispose(),
    },
  );
  return app;
}
