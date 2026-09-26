// Internals — the consolidated Task Manager + Bus Monitor + Registry Editor
// + Performance/File-System/Network/Catalog diagnostics, on the sdk/gui
// toolkit. Single (singleton) window, minimized on first launch (matches the
// classic app — it's a diagnostics tool, not something that should grab
// focus on boot). This file is lifecycle-only; every tab's UI lives in
// view*.ts (see view.ts for the tab-switch shell).

import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
import { buildInternalsView, type InternalsView } from "./view.ts";

export function create(context: AppFactoryContext) {
  return toolkitApp<InternalsView>(
    context,
    {
      app: "internals",
      title: "Internals",
      label: "Internals",
      singleton: true,
      minimized: true,
      width: 720,
      height: 480,
      minWidth: 560,
      minHeight: 360,
    },
    (window) => buildInternalsView(window),
    {
      onQuit: (view) => view.dispose(),
    },
  );
}
