// settings-yorenet — lifecycle; UI in ./view.ts

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildYoreNetSettingsView, type YoreNetSettingsView } from "./view.ts";

export function create(context: AppFactoryContext) {
  const app = toolkitApp<YoreNetSettingsView>(
    context,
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
    (window) =>
      buildYoreNetSettingsView(window, {
        requestHide: () => {
          app.hide();
        },
      }),
    {
      onShow: (view) => view.refresh(),
      onQuit: (view) => {
        view.dispose();
      },
    },
  );
  // settings-yorenet:<tab> opens on that tab (the Sharing tray menu's rows).
  // dispatchUrl hands over the parsed URL (or the raw text when it has none).
  async function openUrl(url: URL | string): Promise<void> {
    await app.show();
    const tab = String(url)
      .replace(/^settings-yorenet:/i, "")
      .replace(/^\/+/, "");
    app.active()?.selectTab(tab);
  }

  return { ...app, openUrl };
}
