// Editor data layer (ported from v1 apps/calendar/editor.js collect/collectRecur/
// populate). Pure form-state ↔ event-record mapping — the error-prone part (all-day
// date math, end-time clamping, end-of-day `until`, recurrence-rule assembly) lives
// here, bun-tested, so the editor UI (a later slice) only wires widgets to these.
// No DOM / capability imports.
import {
  parseDateInput, parseTimeInput, toDateInput, toTimeInput,
  startOfDay, addDays, WEEKDAY_CODES,
} from "./date-util.ts";
import type { CalendarEvent, RecurRule } from "./recurrence.ts";

const DEFAULT_UNTIL_DAYS = 90;
const DEFAULT_COUNT = 10;
const MIN_TIMED_MS = 30 * 60_000;

/** The editor form's value shape — every widget reads/writes one of these fields. */
export interface EditorFields {
  title: string;
  location: string;
  notes: string;
  category: string;
  allDay: boolean;
  startDate: string; // "yyyy-mm-dd"
  startTime: string; // "HH:MM" (24h)
  endDate: string;
  endTime: string;
  freq: "none" | "WEEKLY" | "MONTHLY" | "YEARLY";
  interval: number;
  byday: string[]; // WEEKLY weekday codes
  rend: "never" | "on" | "after";
  until: string; // "yyyy-mm-dd"
  count: number;
}

/** The event data a Save produces — the shape store.createEvent/updateEvent accept. */
export type EventData = Partial<CalendarEvent> & { dtStart: number; dtEnd: number };

/** Form defaults for a NEW event (v1 newEventSeed): 9–10am on the chosen day. */
export function emptyFields(defaultDate: Date | null, nowMs: number): EditorFields {
  const base = startOfDay(defaultDate ?? new Date(nowMs));
  const start = new Date(base);
  start.setHours(9, 0, 0, 0);
  const end = new Date(base);
  end.setHours(10, 0, 0, 0);
  return {
    title: "", location: "", notes: "", category: "personal", allDay: false,
    startDate: toDateInput(start), startTime: toTimeInput(start),
    endDate: toDateInput(end), endTime: toTimeInput(end),
    freq: "none", interval: 1, byday: [WEEKDAY_CODES[start.getDay()]],
    rend: "never", until: toDateInput(addDays(start, DEFAULT_UNTIL_DAYS)), count: DEFAULT_COUNT,
  };
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** Form values populated FROM an existing event (v1 populate, reversed). */
export function fieldsFromEvent(ev: CalendarEvent): EditorFields {
  const allDay = ev.allDay === true;
  const start = new Date(ev.dtStart);
  const endRaw = new Date(ev.dtEnd);
  // An all-day event's stored dtEnd is exclusive (next-day midnight); show the
  // inclusive last day in the picker (v1 endDisplay).
  const endDisplay = allDay ? addDays(endRaw, -1) : endRaw;
  const r = ev.recur ?? null;
  const freq = r?.freq ?? "none";
  const byday = r?.byday && r.byday.length ? r.byday : [WEEKDAY_CODES[start.getDay()]];
  const rend: EditorFields["rend"] = r?.until != null ? "on" : r?.count != null ? "after" : "never";
  const until = r?.until != null ? toDateInput(new Date(r.until)) : toDateInput(addDays(start, DEFAULT_UNTIL_DAYS));
  return {
    title: str(ev.title), location: str(ev.location), notes: str(ev.notes),
    category: typeof ev.category === "string" ? ev.category : "personal",
    allDay,
    startDate: toDateInput(start), startTime: toTimeInput(start),
    endDate: toDateInput(endDisplay), endTime: toTimeInput(endRaw),
    freq, interval: Math.max(1, r?.interval ?? 1), byday,
    rend, until, count: r?.count ?? DEFAULT_COUNT,
  };
}

/** Assemble the recurrence rule from form fields (v1 collectRecur), or null. */
export function buildRecur(fields: EditorFields, dtStart: number): RecurRule | null {
  if (fields.freq === "none") return null;
  const interval = Math.max(1, Math.trunc(fields.interval) || 1);
  const rule: RecurRule = { freq: fields.freq, interval };
  if (fields.freq === "WEEKLY") {
    const byday = fields.byday.filter((d) => WEEKDAY_CODES.includes(d));
    if (byday.length) rule.byday = byday;
  } else if (fields.freq === "MONTHLY") {
    rule.bymonthday = new Date(dtStart).getDate();
  }
  if (fields.rend === "on") {
    const until = parseDateInput(fields.until);
    if (until) {
      until.setHours(23, 59, 59, 999); // include the last day's instances
      rule.until = until.getTime();
    }
  } else if (fields.rend === "after") {
    rule.count = Math.max(1, Math.trunc(fields.count) || 1);
  }
  return rule;
}

/** Collect form fields into event data (v1 collect). `prev` preserves exdates/
 *  overrides when the recurrence is kept (dropped to empty when the rule is removed). */
export function buildEventData(fields: EditorFields, prev?: CalendarEvent | null): EventData {
  const allDay = fields.allDay;
  const sd = parseDateInput(fields.startDate) ?? startOfDay(new Date());
  const ed = parseDateInput(fields.endDate) ?? sd;
  let dtStart: number;
  let dtEnd: number;
  if (allDay) {
    dtStart = startOfDay(sd).getTime();
    dtEnd = startOfDay(addDays(ed, 1)).getTime(); // exclusive next-day midnight
  } else {
    const [sh, sm] = parseTimeInput(fields.startTime);
    const [eh, em] = parseTimeInput(fields.endTime);
    const start = new Date(sd);
    start.setHours(sh, sm, 0, 0);
    const end = new Date(ed);
    end.setHours(eh, em, 0, 0);
    if (end.getTime() <= start.getTime()) end.setTime(start.getTime() + MIN_TIMED_MS);
    dtStart = start.getTime();
    dtEnd = end.getTime();
  }
  const recur = buildRecur(fields, dtStart);
  return {
    title: fields.title.trim(),
    location: fields.location.trim(),
    notes: fields.notes,
    category: fields.category || "other",
    allDay,
    dtStart,
    dtEnd,
    recur,
    exdates: recur ? prev?.exdates ?? [] : [],
    overrides: recur ? prev?.overrides ?? {} : {},
  };
}
