// Sharing settings — lifecycle-only; the UI lives in ./view.ts (DOM-free,
// gate-checked). Singleton utility window. onShow re-reads sharing/identity
// state so reopening reflects changes made elsewhere, then focuses the
// computer-name field with its value selected (the rename affordance).

import { toolkitApp } from "../../gui-app.ts";
import { buildSharingView, type SharingView } from "./view.ts";

export function create() {
  const app = toolkitApp<SharingView>(
    {
      app: "settings-sharing",
      title: "Sharing",
      label: "Sharing",
      singleton: true,
      minimized: true,
      utility: true,
      noMinimize: true,
      noMaximize: true,
      noResize: true,
      // No width/height: noResize windows shrink-to-fit their content (the
      // view's w(280) body drives it, exactly like the classic version).
    },
    (chrome) => buildSharingView(chrome, { requestHide: () => app.hide() }),
    {
      onShow: async (view) => {
        await view.refresh();
        view.focusName();
      },
      onQuit: (view) => view.dispose(),
    },
  );
  return app;
}
