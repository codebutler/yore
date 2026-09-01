// Day view — same layout as week, single column. The shared timeline
// builder in week.ts keeps the widget tree and click handlers in one place.

import type { RWidget as Widget } from "../../../../sdk/gui/toolkit.ts";
import { buildTimelineView, type TimelineViewOpts } from "./week.ts";

export function buildDayView(opts: TimelineViewOpts): Widget {
  return buildTimelineView(opts, 1);
}
