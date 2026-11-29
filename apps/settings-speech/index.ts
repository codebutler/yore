// Speech settings (control panel) — lifecycle-only; the UI lives in
// ./view.ts (DOM-free, gate-checked). Singleton, fixed-size. onShow re-reads
// the tts prefs so reopening reflects changes made elsewhere (e.g. the voice
// picked from Text's Voice submenu); onHide stops any test utterance.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildSpeechView, type SpeechView } from "./view.ts";

export function create(context: AppFactoryContext) {
  const app = toolkitApp<SpeechView>(
    context,
    {
      app: "settings-speech",
      title: "Speech",
      label: "Speech",
      singleton: true,
      minimized: true,
      // No width/height: noResize windows shrink-to-fit their content.
      noResize: true,
      noMaximize: true,
    },
    (window) => buildSpeechView(window),
    {
      onShow: (view) => {
        view.refresh();
      },
      onHide: (view) => {
        view.stop();
      },
      onQuit: (view) => {
        view.dispose();
      },
    },
  );
  return app;
}
