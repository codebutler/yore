// Omnia — multimedia reference library (sdk/gui toolkit). Lifecycle-only:
// the UI lives in view.ts, the corpus/section logic in sections.ts, and the
// reading pane's content DOM in reader-host.js.

import { toolkitApp } from "../../gui-app.ts";
import { buildOmniaView, type OmniaView } from "./view.ts";

export function create() {
  const app = toolkitApp<OmniaView>(
    { app: "omnia", title: "Omnia", singleton: true, width: 820, height: 560 },
    (chrome) => buildOmniaView(chrome),
    {
      onShow: (view) => view.onShown(),
      onQuit: (view) => view.dispose(),
    },
  );
  return app;
}
