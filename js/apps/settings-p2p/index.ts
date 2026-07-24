// settings-p2p — lifecycle; UI in ./view.ts

import { toolkitApp } from "../../gui-app.ts";
import { buildP2pSettingsView, type P2pSettingsView } from "./view.ts";

export function create() {
  const app = toolkitApp<P2pSettingsView>(
    {
      app: "settings-p2p",
      title: "P2P",
      label: "P2P",
      singleton: true,
      minimized: true,
      utility: true,
      noMinimize: true,
      noMaximize: true,
      noResize: true,
      width: 480,
      height: 520,
    },
    (chrome) => buildP2pSettingsView(chrome),
    {
      onShow: (view) => view.refresh(),
      onQuit: (view) => view.dispose(),
    },
  );
  return app;
}
