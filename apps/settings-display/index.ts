// Appearance settings (control panel) — lifecycle-only; the UI lives in
// ./view.ts (DOM-free, gate-checked). Singleton, fixed-size. onShow re-reads
// accent + fx + snap prefs so reopening reflects console / other-tab changes.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildDisplayView, type DisplayView } from "./view.ts";

export function create(context: AppFactoryContext) {
  const app = toolkitApp<DisplayView>(
    context,
    {
      app: "settings-display",
      title: "Appearance",
      label: "Appearance",
      singleton: true,
      minimized: true,
      // No width/height: noResize windows shrink-to-fit their content.
      noResize: true,
      noMaximize: true,
    },
    (window) => buildDisplayView(window),
    {
      onShow: (view) => {
        view.refresh();
      },
    },
  );
  return app;
}
