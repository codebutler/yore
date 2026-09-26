// Groove — drum-machine step sequencer (sdk/gui toolkit). Lifecycle-only;
// UI + transport live in view.ts.
//
// Synth keyboard and MIDI in/out are intentionally not in this MVP —
// shipping the drums first so the foundation (transport, scheduler, grid
// UI, voice library) is exercised before layering more on.

import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
import { buildGrooveView, type GrooveView } from "./view.ts";

export function create(context: AppFactoryContext) {
  return toolkitApp<GrooveView>(
    context,
    { app: "groove", title: "Groove", label: "Groove", singleton: true, minimized: true },
    (window) => buildGrooveView(window),
    {
      // Closing the window quits the app; the transport must not keep
      // sounding — dispose() stops it (and on any close path the registry
      // runs onQuit before dropping the instance).
      onQuit: (view) => view.dispose(),
    },
  );
}
