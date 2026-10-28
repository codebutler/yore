// Glyphs — Character Map–style icon/emoji browser on the sdk/gui toolkit.
// create() is lifecycle-only: the UI lives in ./view.ts (DOM-free, gate-
// checked). Singleton window; hiding parks the grid (all tiles dispose and
// release their image/mask resources — the browser's image cache stays small
// while the window is closed) and showing unparks it, re-rendering the same
// tab/search/selection state the user left.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildGlyphsView, type GlyphsView } from "./view.ts";

export function create(context: AppFactoryContext) {
  return toolkitApp<GlyphsView>(
    context,
    {
      app: "glyphs-mailbox-candidate",
      title: "Glyphs Mailbox Candidate",
      label: "Glyphs Mailbox Candidate",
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
      onHide: (view) => view.park(),
      onQuit: (view) => view.dispose(),
    },
  );
}
