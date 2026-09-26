// Flick — ASCII cinema / video player (sdk/gui toolkit). Lifecycle-only;
// the playback shell lives in view.ts, the bytes in the backends.
//
// Single-instance window. Opening another movie retargets the existing
// window — same pattern as Player's main window.

import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
import { buildFlickView, type FlickEntry, type FlickView } from "./view.ts";

export function create(context: AppFactoryContext) {
  const app = toolkitApp<FlickView>(
    context,
    {
      app: "flick",
      title: "Flick",
      label: "Flick",
      singleton: true,
      minimized: true,
      width: 600,
      height: 420,
    },
    (window) => buildFlickView(window),
    {
      // Plain launches autoplay the default movie (Star Wars asciimation).
      onShow: (view) => view.loadDefaultIfIdle(),
      onHide: (view) => view.pause(),
      onQuit: (view) => view.dispose(),
    },
  );

  async function openFile(entry: FlickEntry) {
    if (!entry) return;
    await app.show();
    await app.active()?.openFile(entry);
  }

  return { ...app, openFile };
}
