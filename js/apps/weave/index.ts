// Weave — authoring side of the in-world web (sdk/gui toolkit).
// Lifecycle-only: the UI lives in view.ts (DOM-free — the editor is the
// `CodeEditor` toolkit widget, the New Page dialog is `textFieldDialog`, and
// the preview iframe's form/link interception is the focused typed driver
// `frame-nav.ts`, driven through `ContentFrame.hostEl`).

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
