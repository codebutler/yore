// Internals — the consolidated Task Manager + Bus Monitor + Registry Editor
// + Performance/File-System/Network/Catalog diagnostics, on the sdk/gui
// toolkit. Single (singleton) window, minimized on first launch (matches the
// classic app — it's a diagnostics tool, not something that should grab
// focus on boot). This file is lifecycle-only; every tab's UI lives in
// view*.ts (see view.ts for the tab-switch shell).

import { toolkitApp } from "../../gui-app.ts";
import { buildInternalsView, type InternalsView } from "./view.ts";
import { importCss } from "../../css-import.js";

// DataTable wraps the shared <cb-table> component, which isn't
// self-contained (see its doc comment in sdk/gui/toolkit.ts) — the
// consuming app must adopt its stylesheet itself.
const tableSheet = importCss(import.meta.url, "../../../css/cb-table.css");

export function create() {
  return toolkitApp<InternalsView>(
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
      // DataTable wraps <cb-table>, the one shared component that isn't
      // self-contained — its stylesheet must be adopted into the shadow.
      styles: [tableSheet],
    },
    (chrome) => buildInternalsView(chrome),
    {
      onQuit: (view) => view.dispose(),
    },
  );
}
