// Security settings — lifecycle-only; the UI lives in ./view.ts (DOM-free,
// gate-checked). Singleton utility window. onShow re-reads the permission
// map so reopening reflects prompts answered elsewhere.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildSecurityView, type SecurityView } from "./view.ts";

export function create(context: AppFactoryContext) {
  return toolkitApp<SecurityView>(
    context,
    {
      app: "settings-security",
      title: "Security",
      label: "Security",
      singleton: true,
      minimized: true,
      utility: true,
      noMinimize: true,
      noMaximize: true,
      width: 492,
      height: 550,
      minWidth: 420,
      minHeight: 460,
    },
    (window) => buildSecurityView(window),
    {
      onShow: (view) => view.refresh(),
      onQuit: (view) => {
        view.dispose();
      },
    },
  );
}
