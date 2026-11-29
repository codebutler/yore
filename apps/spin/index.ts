// Spin — authoring side of the in-world web (sdk/gui toolkit).
// Lifecycle-only: the UI lives in view.ts (DOM-free — the editor is the
// `CodeEditor` toolkit widget, the New Page dialog is a `customDialog`, and
// the preview iframe's form/link interception is the focused typed driver
// the retained WebView navigation capability).

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildSpinView, type SpinView } from "./view.ts";

export function create(context: AppFactoryContext) {
  const app = toolkitApp<SpinView>(
    context,
    { app: "spin", title: "Spin", singleton: true, width: 720, height: 480 },
    (window) => buildSpinView(window),
    {
      onShow: (view) => view.handle.onShown(),
      onQuit: async (view) => {
        const failures: unknown[] = [];
        let completion: Promise<void> | undefined;
        try {
          completion = view.handle.onQuit();
        } catch (error) {
          failures.push(error);
        }
        try {
          view.dispose();
        } catch (error) {
          failures.push(error);
        }
        try {
          await completion;
        } catch (error) {
          failures.push(error);
        }
        if (failures.length === 1) throw failures[0];
        if (failures.length) throw new AggregateError(failures, "Spin quit failed");
      },
    },
  );
  return app;
}
