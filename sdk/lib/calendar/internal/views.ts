// What Calendar's views show, as plain values: the month grid's weeks and
// chips, the week/day timeline's columns and blocks, the agenda's rows, the
// mini-month, the period title and how the arrows step. Pure and headless
// (no store, no widgets): the reader hands in the events and the time, so
// the same functions serve the desktop's calendar and a test's.

import { Color } from "../../../std/color.ts";
import { categoryColor } from "./categories.ts";
import {
  addDays,
  formatDateLong,
  formatDateShort,
  formatMonthYear,
  formatTime,
  formatTimeRange,
  MONTH_LABELS,
  monthGridDays,
  sameDay,
  startOfDay,
  startOfMonth,
  startOfWeek,
  WEEKDAY_LABELS,
  WEEKDAY_SHORT,
} from "./date.ts";
import type { CalEvent } from "./event.ts";
import { expandEvents } from "./recurrence.ts";

/** How many chips a month cell shows before "+ N more". */
export const MONTH_CHIPS = 3;
/** How many all-day chips a timeline column's strip shows. */
export const STRIP_CHIPS = 2;
/** The height of one hour in the timeline, in pixels. */
export const HOUR_PX = 30;
/** How far ahead the agenda looks. */
export const AGENDA_DAYS = 90;
const DAY_MS = 86_400_000;

export type ViewName = "month" | "week" | "day" | "agenda";

/** One event (one occurrence of it) on a view. */
export interface ChipValue {
  /** The occurrence's key: its event's id, then its original start. */
  readonly key: string;
  /** The event's id (a recurring event's series). */
  readonly eventId: string;
  /** The occurrence's original start (a recurring event's instance), or 0. */
  readonly occurrence: number;
  readonly label: string;
  readonly tooltip: string;
  /** The category's colour. */
  readonly color: Color;
  /** The calendar's colour when the event is in a calendar other than My Calendar, else null. */
  readonly calendarColor: Color | null;
  readonly conflict: boolean;
  readonly start: number;
  readonly end: number;
  readonly allDay: boolean;
}

/** One day of a month grid. */
export interface DayValue {
  /** Local midnight. */
  readonly start: number;
  /** Its day of the month. */
  readonly label: string;
  /** Its full date ("Mon, Jun 9, 2003"). */
  readonly tooltip: string;
  /** Whether it belongs to the month before or after. */
  readonly outside: boolean;
  readonly today: boolean;
  /** Whether it is the day the views are on (the mini-month marks it). */
  readonly focused: boolean;
  /** The first chips of the day (at most MONTH_CHIPS). */
  readonly chips: ChipValue[];
  /** How many more events the day has. */
  readonly more: number;
  /** "+ 2 more", or "". */
  readonly moreLabel: string;
  /** The first event not shown, or null. */
  readonly firstHidden: ChipValue | null;
  /** Whether it has any event. */
  readonly busy: boolean;
}

/** A row of seven days. */
export interface WeekValue {
  readonly days: DayValue[];
}

/** One column of the timeline. */
export interface ColumnValue {
  readonly start: number;
  /** "Mon". */
  readonly weekday: string;
  /** "6/9". */
  readonly date: string;
  readonly today: boolean;
  /** The day's first all-day events (at most STRIP_CHIPS). */
  readonly allDay: ChipValue[];
  readonly moreAllDay: number;
}

/** A timed event's block on the timeline. */
export interface BlockValue {
  readonly chip: ChipValue;
  /** Which column (0 to the column count less one). */
  readonly column: number;
  /** Pixels from the top of the hours. */
  readonly top: number;
  readonly height: number;
  /** The start time ("9:00 AM"). */
  readonly time: string;
}

/** The week or day timeline. */
export interface TimelineValue {
  readonly columns: ColumnValue[];
  readonly blocks: BlockValue[];
  /** Whether any column has an all-day event. */
  readonly anyAllDay: boolean;
  /** Pixels from the top of the hours to now, or -1 when today is not shown. */
  readonly nowTop: number;
  /** The whole height of the hours, in pixels. */
  readonly height: number;
}

/** One row of the agenda: a day heading, or an event under it. */
export interface AgendaValue {
  /** "day" or "event". */
  readonly kind: "day" | "event";
  /** The day's date, or the event's time range. */
  readonly label: string;
  /** The event's title and place (an event row), or "". */
  readonly detail: string;
  readonly today: boolean;
  readonly chip: ChipValue | null;
}

function keyOf(event: CalEvent): string {
  return `${event.parentId ?? event.id ?? ""}:${String(event.originalStart ?? event.dtStart)}`;
}

/** The chip an occurrence shows as. */
export function chipFor(event: CalEvent, timed: boolean): ChipValue {
  const title = event.title || "(untitled)";
  const label = event.allDay || !timed ? title : `${formatTime(new Date(event.dtStart))} ${title}`;
  const shared = typeof event.calendarId === "string" && event.calendarId !== "mine";
  return {
    key: keyOf(event),
    eventId: event.parentId ?? event.id ?? "",
    occurrence: event.recur ? (event.originalStart ?? event.dtStart) : 0,
    label,
    tooltip:
      (event.allDay
        ? title
        : `${title}\n${formatTime(new Date(event.dtStart))} – ${formatTime(new Date(event.dtEnd))}`) +
      (event.location ? ` — ${event.location}` : ""),
    color: Color.parse(categoryColor(event.category ?? "other")) ?? Color.accent,
    calendarColor: shared ? (Color.parse(String(event.calendarColor)) ?? Color.share) : null,
    conflict: !!event.conflict,
    start: event.dtStart,
    end: event.dtEnd,
    allDay: !!event.allDay,
  };
}

function covers(event: CalEvent, dayStart: number): boolean {
  const next = addDays(new Date(dayStart), 1).getTime();
  return event.dtStart < next && event.dtEnd > dayStart;
}

function byDay(a: CalEvent, b: CalEvent): number {
  if (!!a.allDay !== !!b.allDay) return a.allDay ? -1 : 1;
  return a.dtStart - b.dtStart;
}

/** The six weeks of `focus`'s month, each day with its first chips. */
export function monthWeeks(
  events: CalEvent[],
  focus: number,
  now: number,
  selected = 0,
): WeekValue[] {
  const days = monthGridDays(new Date(focus));
  const first = days[0];
  const last = days[days.length - 1];
  if (!first || !last) return [];
  const instances = expandEvents(events, {
    start: first.getTime(),
    end: addDays(last, 1).getTime(),
  });
  const month = startOfMonth(new Date(focus)).getMonth();
  const today = new Date(now);
  const chosen = selected ? startOfDay(new Date(selected)).getTime() : -1;
  const weeks: WeekValue[] = [];
  for (let w = 0; w < days.length / 7; w++) {
    const row: DayValue[] = [];
    for (const day of days.slice(w * 7, w * 7 + 7)) {
      const start = day.getTime();
      const items = instances.filter((event) => covers(event, start)).sort(byDay);
      const shown = items.slice(0, MONTH_CHIPS).map((event) => chipFor(event, true));
      const hidden = items[MONTH_CHIPS];
      const more = Math.max(0, items.length - MONTH_CHIPS);
      row.push({
        start,
        label: String(day.getDate()),
        tooltip: formatDateLong(day),
        outside: day.getMonth() !== month,
        today: sameDay(day, today),
        focused: start === chosen,
        chips: shown,
        more,
        moreLabel: more ? `+ ${String(more)} more` : "",
        firstHidden: hidden ? chipFor(hidden, true) : null,
        busy: items.length > 0,
      });
    }
    weeks.push({ days: row });
  }
  return weeks;
}

/** The first day the timeline shows for `focus`: its week's Sunday, or the day itself. */
export function timelineStart(focus: number, columns: number): number {
  const d = new Date(focus);
  return (columns === 7 ? startOfWeek(d) : startOfDay(d)).getTime();
}

/** The week (seven columns) or day (one) holding `focus`. */
export function timeline(
  events: CalEvent[],
  focus: number,
  columns: number,
  now: number,
): TimelineValue {
  const start = timelineStart(focus, columns);
  const days: number[] = [];
  for (let i = 0; i < columns; i++) days.push(addDays(new Date(start), i).getTime());
  const end = addDays(new Date(start), columns).getTime();
  const instances = expandEvents(events, { start, end });
  const today = new Date(now);
  const out: ColumnValue[] = [];
  const blocks: BlockValue[] = [];
  let anyAllDay = false;
  days.forEach((dayStart, column) => {
    const day = new Date(dayStart);
    const allDay = instances.filter((event) => event.allDay && covers(event, dayStart));
    if (allDay.length) anyAllDay = true;
    out.push({
      start: dayStart,
      weekday: WEEKDAY_LABELS[day.getDay()] ?? "",
      date: formatDateShort(day),
      today: sameDay(day, today),
      allDay: allDay.slice(0, STRIP_CHIPS).map((event) => chipFor(event, false)),
      moreAllDay: Math.max(0, allDay.length - STRIP_CHIPS),
    });
    const dayEnd = addDays(day, 1).getTime();
    for (const event of instances) {
      if (event.allDay || !covers(event, dayStart)) continue;
      const from = Math.max(event.dtStart, dayStart);
      const to = Math.min(event.dtEnd, dayEnd);
      const topMinutes = (from - dayStart) / 60_000;
      const minutes = Math.max(15, (to - from) / 60_000);
      blocks.push({
        chip: chipFor(event, false),
        column,
        top: (topMinutes / 60) * HOUR_PX,
        height: (minutes / 60) * HOUR_PX,
        time: formatTime(new Date(event.dtStart)),
      });
    }
  });
  const shown = out.some((column) => column.today);
  return {
    columns: out,
    blocks,
    anyAllDay,
    nowTop: shown ? ((today.getHours() * 60 + today.getMinutes()) / 60) * HOUR_PX : -1,
    height: 24 * HOUR_PX,
  };
}

/** The hour a press `y` pixels down the timeline falls in, on the day starting `dayStart`. */
export function hourAt(dayStart: number, y: number): number {
  const hour = Math.max(0, Math.min(23, Math.floor(y / HOUR_PX)));
  const when = new Date(dayStart);
  when.setHours(hour, 0, 0, 0);
  return when.getTime();
}

/** The agenda from `focus`: a heading for each day with events, then its events. */
export function agenda(events: CalEvent[], focus: number, now: number): AgendaValue[] {
  const start = startOfDay(new Date(focus)).getTime();
  const end = startOfDay(addDays(new Date(focus), AGENDA_DAYS)).getTime();
  const visible = expandEvents(events, { start, end }).sort((a, b) => a.dtStart - b.dtStart);
  const today = new Date(now);
  const rows: AgendaValue[] = [];
  let current = -1;
  for (const event of visible) {
    const day = startOfDay(new Date(Math.max(event.dtStart, start)));
    if (day.getTime() !== current) {
      current = day.getTime();
      rows.push({
        kind: "day",
        label: formatDateLong(day),
        detail: "",
        today: sameDay(day, today),
        chip: null,
      });
    }
    rows.push({
      kind: "event",
      label: formatTimeRange(new Date(event.dtStart), new Date(event.dtEnd), !!event.allDay),
      detail: (event.title || "(untitled)") + (event.location ? ` — ${event.location}` : ""),
      today: false,
      chip: chipFor(event, false),
    });
  }
  return rows;
}

/** A week's range, with a month and a year said once where both days share it:
 *  "December 21 – 27, 2026", "November 29 – December 5, 2026". */
function formatWeek(start: Date, end: Date): string {
  const month = (d: Date) => String(MONTH_LABELS[d.getMonth()]);
  const last = `${String(end.getDate())}, ${String(end.getFullYear())}`;
  const first = `${month(start)} ${String(start.getDate())}`;
  if (start.getFullYear() !== end.getFullYear())
    return `${first}, ${String(start.getFullYear())} – ${month(end)} ${last}`;
  if (start.getMonth() !== end.getMonth()) return `${first} – ${month(end)} ${last}`;
  return `${first} – ${last}`;
}

/** The period title over a view: "June 2003", a week's range, a day, or "Agenda". */
export function periodTitle(view: string, focus: number): string {
  const d = new Date(focus);
  if (view === "week") {
    const start = startOfWeek(d);
    return formatWeek(start, addDays(start, 6));
  }
  if (view === "day") return formatDateLong(d);
  if (view === "agenda") return "Agenda";
  return formatMonthYear(d);
}

/** Where the views go from `focus` by `delta` periods of `view`. */
export function stepFocus(view: string, focus: number, delta: number): number {
  const d = new Date(focus);
  if (view === "month") return new Date(d.getFullYear(), d.getMonth() + delta, 1).getTime();
  if (view === "week") return addDays(d, delta * 7).getTime();
  return addDays(d, delta).getTime();
}

/** Where Today takes `view`: today's month's first day (month), else today. */
export function homeFocus(view: string, now: number): number {
  const d = new Date(now);
  return (view === "month" ? startOfMonth(d) : startOfDay(d)).getTime();
}

/** The month title ("June 2003") of `focus`. */
export function monthTitle(focus: number): string {
  return formatMonthYear(new Date(focus));
}

/** The weekday initials heading a mini-month. */
export function weekdayInitials(): string[] {
  return [...WEEKDAY_SHORT];
}

/** The weekday names heading a month grid. */
export function weekdayNames(): string[] {
  return [...WEEKDAY_LABELS];
}

/** `month` moved by `delta` months (its first day). */
export function stepMonth(month: number, delta: number): number {
  const d = new Date(month);
  return new Date(d.getFullYear(), d.getMonth() + delta, 1).getTime();
}

/** The day `ms` falls on, at local midnight. */
export function dayOf(ms: number): number {
  return startOfDay(new Date(ms)).getTime();
}

/** The first day of the month `ms` falls in. */
export function monthOf(ms: number): number {
  return startOfMonth(new Date(ms)).getTime();
}

export { DAY_MS };
