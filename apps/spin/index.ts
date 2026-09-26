// Spin — authoring side of the in-world web (sdk/gui toolkit).
// Lifecycle-only: the UI lives in view.ts (DOM-free — the editor is the
// `CodeEditor` toolkit widget, the New Page dialog is `textFieldDialog`, and
// the preview iframe's form/link interception is the focused typed driver
// the retained WebView navigation capability).

import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
import { buildSpinView, type SpinView } from "./view.ts";

export function create(context: AppFactoryContext) {
  const app = toolkitApp<SpinView & { onQuit(): void }>(
    context,
    { app: "spin", title: "Spin", singleton: true, width: 720, height: 480 },
    (window) => buildSpinView(window),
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
