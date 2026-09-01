// Calendar view dispatcher — maps a ViewName to its widget builder. Each view
// module (month/week/day/agenda) exports a pure buildXxxView(opts) returning
// a fresh toolkit widget tree for the given render args; the caller
// (index.ts) rebuilds the whole tree on every render and hands it to
// view.ts's setViewContent, which swaps it in via a reactive slot (see
// bindWidget in sdk/gui/toolkit.ts) — no per-view unmount hook is needed, the
// previous widget disposes automatically when the slot re-renders.

import type { RWidget as Widget } from "../../../../sdk/gui/toolkit.ts";
import type { ViewName } from "../calendar-model.ts";
import type { CalEvent } from "./common.ts";
import { buildMonthView } from "./month.ts";
import { buildWeekView } from "./week.ts";
import { buildDayView } from "./day.ts";
import { buildAgendaView } from "./agenda.ts";

export interface ViewRenderArgs {
  focusDate: Date;
  events: CalEvent[];
  onCreate: (d: Date) => void;
  onEdit: (e: CalEvent) => void;
}

export function buildView(name: ViewName, args: ViewRenderArgs): Widget {
  switch (name) {
    case "week":
      return buildWeekView(args);
    case "day":
      return buildDayView(args);
    case "agenda":
      return buildAgendaView(args);
    case "month":
    default:
      return buildMonthView(args);
  }
}
