// Atlas's Overview panel: the whole built-in map small, with a rectangle for
// what the main map shows. Press or drag on it to move the map there. The
// engine draws it (map-canvas.ts mountOverview); this is the canvas.

import { Box, Canvas, type Widget } from "../../../sdk/gui/toolkit.ts";
import type { AtlasContext } from "../context.ts";

export function buildOverviewPanel(ctx: AtlasContext): Widget {
  // Shrinks with its slot: at Atlas's smallest window the panel is short, and
  // a taller floor would draw the inset under the tab strip.
  const canvas = new Canvas().wFull().grow().minH(0);
  canvas.own(ctx.engine.mountOverview(canvas));
  return new Box().flexCol().p(8).grow().minH(0).clip().child(canvas);
}
