// The event editor's fields as plain values, and the event they describe:
// `formFor` fills the fields from an event (or a new one's defaults), and
// `collectForm` reads them back into the fields an event file holds. The
// date and time fields are the strings a date and a time field show
// ("2003-06-09", "14:30"), read in local time. Pure and headless.

import {
  addDays,
  parseDateInput,
  parseTimeInput,
  startOfDay,
  toDateInput,
  toTimeInput,
  WEEKDAY_CODES,
} from "./date.ts";
import type { Attendee, CalendarEventRecord } from "./store.ts";

/** Someone invited to an event. */
export interface FormPerson {
  readonly pubkey: string;
  readonly name: string;
  /** "accepted", "declined" or "pending". */
  readonly rsvp: string;
}

/** The fields of the event editor. */
export interface FormValue {
  /** The event's id, or "" for a new one. */
  readonly id: string;
  readonly title: string;
  readonly location: string;
  readonly notes: string;
  readonly privateNote: string;
  readonly category: string;
  readonly calendarId: string;
  readonly startDate: string;
  readonly startTime: string;
  readonly endDate: string;
  readonly endTime: string;
  readonly allDay: boolean;
  /** "none", "WEEKLY", "MONTHLY" or "YEARLY". */
  readonly repeat: string;
  readonly interval: string;
  /** The weekdays a weekly event repeats on ("MO", "TU", …). */
  readonly weekdays: readonly string[];
  /** "never", "on" or "after". */
  readonly ends: string;
  readonly until: string;
  readonly count: string;
  readonly people: readonly FormPerson[];
  /** Whether the event meets in a Buzz room. */
  readonly meeting: boolean;
  readonly showTitleToBuddies: boolean;
  /** The occurrence opened (a recurring event's instance start), or 0. */
  readonly occurrence: number;
}

interface RecurRule {
  freq: string;
  interval: number;
  byday?: string[];
  bymonthday?: number;
  until?: number;
  count?: number;
}

function ruleOf(event: CalendarEventRecord | null): RecurRule | null {
  const raw = event?.recur;
  if (!raw || typeof raw !== "object") return null;
  const rule = raw as Partial<RecurRule>;
  return typeof rule.freq === "string" ? { interval: 1, ...rule, freq: rule.freq } : null;
}

/** A new event's start: 9:00 on `day` (today when 0), an hour long. */
export function newEventTimes(day: number, now: number): { dtStart: number; dtEnd: number } {
  const start = startOfDay(new Date(day || now));
  start.setHours(9, 0, 0, 0);
  const end = new Date(start);
  end.setHours(10, 0, 0, 0);
  return { dtStart: start.getTime(), dtEnd: end.getTime() };
}

/** The editor's fields for `event`, or for a new event on `day`. A time of day other than midnight in `day` is kept as the start. */
export function formFor(
  event: CalendarEventRecord | null,
  day: number,
  now: number,
  occurrence = 0,
): FormValue {
  let dtStart: number;
  let dtEnd: number;
  if (event) {
    dtStart = event.dtStart;
    dtEnd = event.dtEnd;
  } else if (day && startOfDay(new Date(day)).getTime() !== day) {
    dtStart = day;
    dtEnd = day + 60 * 60_000;
  } else ({ dtStart, dtEnd } = newEventTimes(day, now));
  const allDay = !!event?.allDay;
  const start = new Date(dtStart);
  const rawEnd = new Date(dtEnd);
  const shownEnd = allDay ? addDays(rawEnd, -1) : rawEnd;
  const rule = ruleOf(event);
  const seedDay = WEEKDAY_CODES[start.getDay()] ?? "SU";
  return {
    id: event?.id ?? "",
    title: event?.title ?? "",
    location: event?.location ?? "",
    notes: event?.notes ?? "",
    privateNote: event?.privateNote ?? "",
    category: event?.category || "personal",
    calendarId: event?.calendarId || "mine",
    startDate: toDateInput(start),
    startTime: toTimeInput(start),
    endDate: toDateInput(shownEnd),
    endTime: toTimeInput(rawEnd),
    allDay,
    repeat: rule?.freq ?? "none",
    interval: String(rule?.interval || 1),
    weekdays: rule?.byday ? [...rule.byday] : [seedDay],
    ends: rule?.until ? "on" : rule?.count ? "after" : "never",
    until: toDateInput(new Date(rule?.until ?? addDays(start, 90).getTime())),
    count: String(rule?.count ?? 10),
    people: (event?.attendees ?? []).map((a) => ({
      pubkey: a.pubkey,
      name: a.name ?? "",
      rsvp: a.rsvp || "pending",
    })),
    meeting: !!event?.meeting,
    showTitleToBuddies: event?.showTitleToBuddies ?? false,
    occurrence,
  };
}

/** The start and end the fields say (an all-day event ends at the midnight after its last day; a timed end before its start is half an hour after it). */
export function formTimes(
  form: Pick<FormValue, "allDay" | "startDate" | "startTime" | "endDate" | "endTime">,
  fallback: number,
): { dtStart: number; dtEnd: number } {
  const startDate = parseDateInput(form.startDate) ?? startOfDay(new Date(fallback));
  const endDate = parseDateInput(form.endDate) ?? startDate;
  if (form.allDay)
    return {
      dtStart: startOfDay(startDate).getTime(),
      dtEnd: startOfDay(addDays(endDate, 1)).getTime(),
    };
  const [startHour, startMinute] = parseTimeInput(form.startTime);
  const [endHour, endMinute] = parseTimeInput(form.endTime);
  const start = new Date(startDate);
  start.setHours(startHour, startMinute, 0, 0);
  const end = new Date(endDate);
  end.setHours(endHour, endMinute, 0, 0);
  if (end <= start) end.setTime(start.getTime() + 30 * 60_000);
  return { dtStart: start.getTime(), dtEnd: end.getTime() };
}

function collectRule(form: FormValue, dtStart: number): RecurRule | null {
  if (form.repeat === "none" || !form.repeat) return null;
  const rule: RecurRule = {
    freq: form.repeat,
    interval: Math.max(1, parseInt(form.interval, 10) || 1),
  };
  if (form.repeat === "WEEKLY") {
    const byday = WEEKDAY_CODES.filter((code) => form.weekdays.includes(code));
    if (byday.length) rule.byday = byday;
  } else if (form.repeat === "MONTHLY") rule.bymonthday = new Date(dtStart).getDate();
  if (form.ends === "on") {
    const until = parseDateInput(form.until);
    if (until) {
      until.setHours(23, 59, 59, 999);
      rule.until = until.getTime();
    }
  } else if (form.ends === "after") rule.count = Math.max(1, parseInt(form.count, 10) || 1);
  return rule;
}

/** The event the fields describe, over `seed` (the event being edited, or null). Invitees and a meeting only in My Calendar. */
export function collectForm(
  form: FormValue,
  seed: CalendarEventRecord | null,
  now: number,
): Partial<CalendarEventRecord> & { dtStart: number; dtEnd: number; calendarId: string } {
  const { dtStart, dtEnd } = formTimes(form, seed?.dtStart ?? now);
  const recur = collectRule(form, dtStart);
  const shared = form.calendarId !== "mine";
  const previous = seed?.attendees ?? [];
  const attendees: Attendee[] = shared
    ? []
    : form.people.map((person) => {
        const before = previous.find((a) => a.pubkey === person.pubkey);
        return before
          ? { ...before, name: person.name || before.name }
          : { pubkey: person.pubkey, name: person.name, rsvp: "pending" };
      });
  return {
    calendarId: form.calendarId || "mine",
    title: form.title.trim(),
    location: form.location.trim(),
    notes: form.notes,
    category: form.category || "other",
    allDay: form.allDay,
    dtStart,
    dtEnd,
    recur,
    exdates: recur ? (seed?.exdates ?? []) : [],
    overrides: recur ? (seed?.overrides ?? {}) : {},
    attendees,
    ...(shared ? {} : { showTitleToBuddies: form.showTitleToBuddies }),
    organizer: shared ? "" : (seed?.organizer ?? ""),
    organizerName: shared ? "" : (seed?.organizerName ?? ""),
  };
}
