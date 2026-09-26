// Add/Remove Programs — lifecycle-only; the UI lives in ./view.ts (DOM-free,
// gate-checked). Singleton; onShow re-resolves package status so the list
// reflects installs/removals made elsewhere (Filer, the Setup wizard).

import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
import { buildPackagesView, type PackagesView } from "./view.ts";

export function create(context: AppFactoryContext) {
  return toolkitApp<PackagesView>(
    context,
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
