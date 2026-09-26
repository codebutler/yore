// Omnia — multimedia reference library (sdk/gui toolkit). Lifecycle-only:
// the UI lives in view.ts, the corpus/section logic in sections.ts, and the
// reading pane's content DOM in reader-host.js.

import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
import { buildOmniaView, type OmniaView } from "./view.ts";

export function create(context: AppFactoryContext) {
  const app = toolkitApp<OmniaView>(
    context,
    { app: "omnia", title: "Omnia", singleton: true, width: 820, height: 560 },
    (window) => buildOmniaView(window),
    {
      onShow: (view) => view.onShown(),
      onQuit: (view) => view.dispose(),
    },
  );
  return app;
}
