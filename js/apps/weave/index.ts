// Weave — authoring side of the in-world web (sdk/gui toolkit).
// Lifecycle-only: the UI lives in view.ts; DOM-owning wiring (CodeMirror,
// splitters, iframe, dialogs) in dom-host.js.

import { toolkitApp } from "../../gui-app.ts";
import { buildWeaveView, type WeaveView } from "./view.ts";

export function create() {
  const app = toolkitApp<WeaveView & { onQuit(): void }>(
    { app: "weave", title: "Weave", singleton: true, width: 720, height: 480 },
    (chrome) => buildWeaveView(chrome),
    {
      onShow: (view) => view.onShown(),
      onQuit: (view) => {
        view.onQuit();
        view.dispose();
      },
    },
  );
  return app;
}
