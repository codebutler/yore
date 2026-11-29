// Glyphs — Character Map–style icon/emoji browser on the sdk/gui toolkit.
// create() is lifecycle-only: the UI lives in ./view.ts (DOM-free, gate-
// checked). Singleton window; hiding parks the grid (all tiles dispose and
// release their image/mask resources — the browser's image cache stays small
// while the window is closed) and showing unparks it, re-rendering the same
// tab/search/selection state the user left.

import { toolkitApp, type ToolkitAppContext } from "../../sdk/system/windows/toolkit.ts";
import { buildGlyphsView, type GlyphsView } from "./view.ts";

export function create(context: ToolkitAppContext) {
  return toolkitApp<GlyphsView>(
    context,
    {
      app: "glyphs",
      title: "Glyphs",
      label: "Glyphs",
      singleton: true,
      minimized: true,
      width: 640,
      height: 540,
      minWidth: 360,
      minHeight: 320,
    },
    (window) => buildGlyphsView(window),
    {
      onShow: async (view) => {
        view.unpark();
        await view.ready;
      },
      onHide: (view) => {
        view.park();
      },
      onQuit: (view) => {
        view.dispose();
      },
    },
  );
}
