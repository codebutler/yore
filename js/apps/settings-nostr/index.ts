// settings-nostr — lifecycle; UI in ./view.ts

import { toolkitApp } from "../../gui-app.ts";
import { buildNostrSettingsView, type NostrSettingsView } from "./view.ts";

export function create() {
  const app = toolkitApp<NostrSettingsView>(
    {
      app: "settings-nostr",
      title: "Nostr",
      label: "Nostr",
      singleton: true,
      minimized: true,
      utility: true,
      noMinimize: true,
      noMaximize: true,
      noResize: true,
      width: 480,
      height: 520,
    },
    (chrome) => buildNostrSettingsView(chrome),
    {
      onShow: (view) => view.refresh(),
      onQuit: (view) => view.dispose(),
    },
  );
  return app;
}
