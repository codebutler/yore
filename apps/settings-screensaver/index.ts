// Screen Saver settings — lifecycle-only; the UI lives in ./view.ts (DOM-free,
// gate-checked). Singleton, fixed-size. onShow re-reads orchestrator config so
// reopening reflects changes made elsewhere (e.g. a saver toggled via preview).

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildScreensaverView, type ScreensaverView } from "./view.ts";

export function create(context: AppFactoryContext) {
  const app = toolkitApp<ScreensaverView>(
    context,
    {
      app: "settings-screensaver",
      title: "Screen Saver",
      label: "Screen Saver",
      singleton: true,
      minimized: true,
      // No width/height: noResize windows shrink-to-fit their content
      // (app-mount sizes fixed dialogs from the body; the view's minW(300)
      // and pool height drive it, exactly like the classic version).
      noResize: true,
      noMaximize: true,
    },
    (window) =>
      buildScreensaverView(window, {
        requestHide: () => {
          app.hide();
        },
      }),
    {
      onShow: (view) => {
        view.refresh();
      },
      onQuit: (view) => {
        view.dispose();
      },
    },
  );
  return app;
}
