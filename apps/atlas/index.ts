// Atlas — a road atlas of the continental US (sdk/gui toolkit). Lifecycle-
// only: the window (dock panels, toolbar commands, status bar) lives in
// view.ts and panels/, the canvas map engine (pan/zoom, tile streaming,
// pushpins) in map-canvas.ts, routing and the Find index in the routing
// worker (route-worker.ts), and the projection math + reactive UI state in
// store.ts.
//
// The base map (us.json/world.json, vendored) is always available offline;
// the optional "Atlas Data" / vintage TIGER editions and terrain/hydrography
// overlays are on-demand disc packages (issue #288) the Layers panel installs
// on first pick — see data-source.ts. Nothing here forces an install on
// launch.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildAtlasView, type AtlasViewHandle } from "./view.ts";

export function create(context: AppFactoryContext) {
  return toolkitApp<AtlasViewHandle>(
    context,
    {
      app: "atlas",
      title: "Atlas",
      singleton: true,
      width: 1040,
      height: 660,
      // Measured with every panel open and a route (Itinerary at its default
      // 250 px): 540 px tall keeps the map 206 px tall (≥ 200); 720 px wide
      // keeps the Itinerary table beside its strip map (narrower, the strip
      // map takes the whole panel). No panel draws under its tab strip here.
      minWidth: 720,
      minHeight: 540,
    },
    (window) => buildAtlasView(window),
    {
      onQuit: (view) => {
        view.onQuit();
      },
    },
  );
}
