// Security settings — lifecycle-only; the UI lives in ./view.ts (DOM-free,
// gate-checked). Singleton utility window. onShow re-reads the permission
// map so reopening reflects prompts answered elsewhere.

import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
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
      noResize: true,
      // No width/height: noResize windows shrink-to-fit their content (the
      // view's w(384) body drives it).
    },
    (window) => buildSecurityView(window),
    {
      onShow: (view) => view.refresh(),
      onQuit: (view) => view.dispose(),
    },
  );
}
