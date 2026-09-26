// settings-yorenet — lifecycle; UI in ./view.ts

import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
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
    (window) => buildYoreNetSettingsView(window, { requestHide: () => app.hide() }),
    {
      onShow: (view) => view.refresh(),
      onQuit: (view) => view.dispose(),
    },
  );
  return app;
}
