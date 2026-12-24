// Power settings: lifecycle only; the panel is view.ts.
import type { AppFactoryContext } from "../../../../sdk/system/apps.ts";
import { toolkitApp } from "../../../../sdk/system/windows/toolkit-app.ts";
import { buildPowerView } from "./view.ts";

export function create(context: AppFactoryContext) {
  return toolkitApp(
    context,
    {
      app: "settings-power",
      title: "Power",
      label: "Power",
      singleton: true,
      minimized: true,
      noResize: true,
      noMaximize: true,
    },
    buildPowerView,
    {
      onQuit: (view) => {
        view.dispose();
      },
    },
  );
}
