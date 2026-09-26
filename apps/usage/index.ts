// Disk Usage — lifecycle only (DOM-free): a singleton toolkit window over
// the analyzer view. The scanner lives in store.ts, the UI in view.ts.

import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
import { rootNode, scanning } from "./store.ts";
import { buildUsageView, type UsageView } from "./view.ts";

export function create(context: AppFactoryContext) {
  return toolkitApp<UsageView>(
    context,
    {
      app: "usage",
      title: "Disk Usage",
      label: "Disk Usage",
      singleton: true,
      minimized: true,
      width: 860,
      height: 520,
      minWidth: 560,
      minHeight: 340,
    },
    (window) => buildUsageView(window),
    {
      onShow(view) {
        // First open (or reopened with nothing scanned yet) → kick a scan.
        if (!rootNode.get() && !scanning.get()) view.rescan();
      },
      onQuit: (view) => view.dispose(),
    },
  );
}
