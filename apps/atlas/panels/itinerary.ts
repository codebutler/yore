// Atlas's Itinerary panel. A placeholder until its task fills it in.

import { EmptyState, type Widget } from "../../../sdk/gui/toolkit.ts";
import type { AtlasContext } from "../context.ts";

export function buildItineraryPanel(_ctx: AtlasContext): Widget {
  return new EmptyState("Itinerary");
}
