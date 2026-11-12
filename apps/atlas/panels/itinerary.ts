// Atlas's Itinerary panel. For now the strip ribbon alone (panels/ribbon.ts),
// mounted here so it can be seen; Task 15 puts it beside the itinerary table
// in a SplitView.

import { Box, type Widget } from "../../../sdk/gui/toolkit.ts";
import type { AtlasContext } from "../context.ts";
import { buildRibbon } from "./ribbon.ts";

export function buildItineraryPanel(ctx: AtlasContext): Widget {
  return new Box()
    .flexRow()
    .items("stretch")
    .grow()
    .minH(0)
    .child(buildRibbon(ctx).w(220).flexNone());
}
