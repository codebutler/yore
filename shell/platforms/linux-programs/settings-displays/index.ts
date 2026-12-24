// Displays settings: lifecycle only; the panel is view.ts.
import type { AppFactoryContext } from "../../../../sdk/system/apps.ts";
import { toolkitApp } from "../../../../sdk/system/windows/toolkit-app.ts";
import { buildDisplaysView } from "./view.ts";

export function create(context: AppFactoryContext) {
  return toolkitApp(
    context,
    {
      app: "settings-displays",
      title: "Displays",
      label: "Displays",
      singleton: true,
      minimized: true,
      noResize: true,
      noMaximize: true,
    },
    buildDisplaysView,
    {
      onQuit: (view) => {
        view.dispose();
      },
    },
  );
}
