// settings-yorenet — lifecycle; UI in ./view.ts

import { toolkitApp } from "../../../sdk/system/windows/toolkit-app.ts";
import { buildYoreNetSettingsView, type YoreNetSettingsView } from "./view.ts";

export function create() {
  const app = toolkitApp<YoreNetSettingsView>(
    {
      app: "settings-yorenet",
      title: "YoreNet",
      label: "YoreNet",
      singleton: true,
      minimized: true,
      width: 720,
      height: 560,
      minWidth: 520,
      minHeight: 380,
    },
    (window) => buildYoreNetSettingsView(window, { requestHide: () => app.hide() }),
    {
      onShow: (view) => view.refresh(),
      onQuit: (view) => view.dispose(),
    },
  );
  return app;
}
