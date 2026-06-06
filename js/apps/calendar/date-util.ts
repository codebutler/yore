// Calendar date constants (ported from v1 apps/calendar/util/date.js). Pure
// data — the recurrence engine keys weekday rules off WEEKDAY_CODES, and the
// month/week views render their headers from the label arrays. Index 0 = Sunday
// throughout (matches JS Date.getDay()). The date MATH/format helpers
// (startOfDay, monthGridDays, formatTime, …) land alongside these as the views
// that need them are ported.

/** Full weekday names, Sunday-first (Date.getDay() index). */
export const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** Single-letter weekday headers, Sunday-first (month/week grid header row). */
export const WEEKDAY_SHORT = ["S", "M", "T", "W", "T", "F", "S"];
/** RFC-5545 weekday codes, Sunday-first — the `byday` vocabulary for WEEKLY rules. */
export const WEEKDAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
/** Full month names, January-first (Date.getMonth() index). */
export const MONTH_LABELS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

// Math helpers — all local-time, driven by Date setters (never ms arithmetic) so
// DST transitions don't silently drift a day-anchored value by an hour. Week
// starts on Sunday (0), matching Outlook 2003.

/** Local midnight (00:00:00.000) of the given day. */
export function startOfDay(d: Date): Date {
  const out = new Date(d);
  out.setHours(0, 0, 0, 0);
  return out;
}

/** The last representable instant (23:59:59.999) of the given day. */
export function endOfDay(d: Date): Date {
  const out = new Date(d);
  out.setHours(23, 59, 59, 999);
  return out;
}

/** Local midnight of the 1st of the given month. */
export function startOfMonth(d: Date): Date {
  const out = new Date(d);
  out.setDate(1);
  out.setHours(0, 0, 0, 0);
  return out;
}

/** The last representable instant of the given month. */
export function endOfMonth(d: Date): Date {
  const out = new Date(d);
  out.setMonth(out.getMonth() + 1, 1);
  out.setHours(0, 0, 0, 0);
  out.setMilliseconds(-1);
  return out;
}

/** d shifted by n days (n may be negative). */
export function addDays(d: Date, n: number): Date {
  const out = new Date(d);
  out.setDate(out.getDate() + n);
  return out;
}

/** The 1st of the month n months from d (a month-NAVIGATION helper — the
 *  day-of-month is intentionally dropped, since callers recompute the grid via
 *  startOfMonth). Anchoring to day 1 before setMonth also avoids month-end
 *  overflow (Jan 31 → Feb, never Mar 3). */
export function addMonths(d: Date, n: number): Date {
  const out = new Date(d);
  const targetMonth = out.getMonth() + n;
  out.setDate(1);
  out.setMonth(targetMonth);
  return out;
}

/** d shifted by n weeks. */
export function addWeeks(d: Date, n: number): Date {
  return addDays(d, n * 7);
}

/** Whether two dates fall on the same local calendar day. */
export function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** Local midnight of the Sunday of the week containing d. */
export function startOfWeek(d: Date): Date {
  const out = startOfDay(d);
  out.setDate(out.getDate() - out.getDay());
  return out;
}

/** The 42-day (6-row) month grid: every day from the Sunday on/before the 1st. Always 42 so the month layout is structurally constant. */
export function monthGridDays(d: Date): Date[] {
  const start = startOfWeek(startOfMonth(d));
  const days: Date[] = [];
  for (let i = 0; i < 42; i++) days.push(addDays(start, i));
  return days;
}

// Format helpers — Intl-free, locale-agnostic output so the retro VT323 chrome
// stays byte-stable across browsers.

/** e.g. "May 2025". */
export function formatMonthYear(d: Date): string {
  return MONTH_LABELS[d.getMonth()] + " " + d.getFullYear();
}

/** e.g. "Sat, May 17, 2025". */
export function formatDateLong(d: Date): string {
  return WEEKDAY_LABELS[d.getDay()] + ", " + MONTH_LABELS[d.getMonth()] + " " + d.getDate() + ", " + d.getFullYear();
}

/** e.g. "5/17". */
export function formatDateShort(d: Date): string {
  return d.getMonth() + 1 + "/" + d.getDate();
}

/** 12-hour clock, e.g. "9:05 AM" / "12:00 PM" (noon) / "12:30 AM" (after midnight). */
export function formatTime(d: Date): string {
  let h = d.getHours();
  const m = d.getMinutes();
  const ampm = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return h + ":" + String(m).padStart(2, "0") + " " + ampm;
}

/** "All day" or "9:00 AM – 10:00 AM" (en-dash). */
export function formatTimeRange(start: Date, end: Date, allDay: boolean): string {
  if (allDay) return "All day";
  return formatTime(start) + " – " + formatTime(end);
}

/** Parse a "yyyy-mm-dd" value (from <input type="date">) into a local-midnight Date, or null if malformed. */
export function parseDateInput(s: string): Date | null {
  if (!s) return null;
  const [y, m, d] = s.split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d, 0, 0, 0, 0);
}

/** Format a Date as "yyyy-mm-dd" for <input type="date">. */
export function toDateInput(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}

/** Format a Date as 24-hour "HH:MM" for <input type="time">. */
export function toTimeInput(d: Date): string {
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}

/** Parse a "HH:MM" value (from <input type="time">) into an [hours, minutes] tuple. */
export function parseTimeInput(s: string): [number, number] {
  if (!s) return [0, 0];
  const [h, m] = s.split(":").map(Number);
  return [h || 0, m || 0];
}
