// Calendar — pure, DOM-free helpers shared by the toolkit view/index and the
// DOM drivers. Kept dependency-light (only util/date.js, itself a browser-free
// leaf) so it imports clean under `bun test`. No widget, no DOM, no store.

import { startOfWeek, addDays, formatMonthYear, formatDateLong } from "./util/date.ts";

export type ViewName = "month" | "week" | "day" | "agenda";

export const VIEW_NAMES: ViewName[] = ["month", "week", "day", "agenda"];

export const VIEW_LABELS: Record<ViewName, string> = {
  month: "Month",
  week: "Week",
  day: "Day",
  agenda: "Agenda",
};

export function isViewName(v: string): v is ViewName {
  return (VIEW_NAMES as string[]).includes(v);
}

// The header string shown for the current view + focus date (moved verbatim
// from the classic index.js). Month → "May 2003"; week → a long-date range;
// day → a single long date; agenda → the constant "Agenda".
export function headerFor(view: ViewName | string, d: Date): string {
  if (view === "week") {
    const start = startOfWeek(d);
    const end = addDays(start, 6);
    return formatDateLong(start) + " – " + formatDateLong(end);
  }
  if (view === "day") return formatDateLong(d);
  if (view === "agenda") return "Agenda";
  return formatMonthYear(d);
}

// The category-filter predicate: `active === null` means "all categories on"
// (no filtering); otherwise keep only events whose category is in the set
// (defaulting a missing category to "other", matching the classic).
export interface CategorizedEvent {
  category?: string;
}
export function filterByCategories<T extends CategorizedEvent>(
  events: T[],
  active: Set<string> | null,
): T[] {
  if (!active) return events;
  return events.filter((e) => active.has(e.category || "other"));
}

// Parse an ISO date/datetime string (or epoch ms number) for the scripting
// verbs. Throws a BAD_ARGS-coded error on an unparseable value.
export function parseWhen(value: unknown, name: string): number {
  const ms = typeof value === "number" ? value : Date.parse(String(value));
  if (!Number.isFinite(ms)) {
    const err = new Error(`"${name}" must be an ISO date/datetime string`) as Error & {
      code?: string;
    };
    err.code = "BAD_ARGS";
    throw err;
  }
  return ms;
}
