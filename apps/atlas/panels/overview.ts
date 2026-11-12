// Atlas's Overview panel. A placeholder until its task fills it in.

import { EmptyState, type Widget } from "../../../sdk/gui/toolkit.ts";
import type { AtlasContext } from "../context.ts";

export function buildOverviewPanel(_ctx: AtlasContext): Widget {
  return new EmptyState("Overview");
}
