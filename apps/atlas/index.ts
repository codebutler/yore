// Atlas — a road atlas of the continental US (sdk/gui toolkit). Lifecycle-
// only: the toolbar/search/statusbar window lives in view.ts, the canvas map
// engine (pan/zoom, tile streaming, pushpins) in map-canvas.ts, and the pure
// projection/distance math + routing graph search + reactive UI state in
// store.ts.
//
// The base map (us.json/world.json, vendored) is always available offline;
// the optional "Atlas Data" / vintage TIGER editions and terrain/hydrography
// overlays are on-demand disc packages (issue #288) the toolbar's layers
// menu installs on first pick — see data-source.js. Nothing here forces an
// install on launch.

import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
import { buildAtlasView, type AtlasViewHandle } from "./view.ts";

export function create(context: AppFactoryContext) {
  return toolkitApp<AtlasViewHandle>(
    context,
    { app: "atlas", title: "Atlas", singleton: true, width: 820, height: 580 },
    (window) => buildAtlasView(window),
    {
      onQuit: (view) => view.onQuit(),
    },
  );
}
