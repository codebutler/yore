// Add/Remove Programs — lifecycle-only; the UI lives in ./view.ts (DOM-free,
// gate-checked). Singleton; onShow re-resolves package status so the list
// reflects installs/removals made elsewhere (Filer, the Setup wizard).

import { toolkitApp } from "../../../sdk/system/windows/toolkit-app.ts";
import { buildPackagesView, type PackagesView } from "./view.ts";

export function create() {
  return toolkitApp<PackagesView>(
    {
      app: "settings-packages",
      title: "Add/Remove Programs",
      label: "Add/Remove Programs",
      singleton: true,
      minimized: true,
      width: 460,
      height: 420,
    },
    (window) => buildPackagesView(window),
    {
      onShow: (view) => view.refresh(),
      onQuit: (view) => view.dispose(),
    },
  );
}
