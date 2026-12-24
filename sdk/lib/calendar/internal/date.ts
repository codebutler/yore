// Date helpers for the Calendar app. Everything uses local time and
// `Date` setters (never millisecond arithmetic) so DST transitions don't
// silently drift event times by an hour. Day-anchored values use
// startOfDay so "May 17 at 00:00 local" round-trips correctly across
// the spring-forward / fall-back boundaries.
//
// Week-start convention: Sunday (0). Matches Outlook 2003.

export const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const WEEKDAY_SHORT = ["S", "M", "T", "W", "T", "F", "S"];
export const WEEKDAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
export const MONTH_LABELS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export function startOfDay(d: string | number | Date) {
  const out = new Date(d);
  out.setHours(0, 0, 0, 0);
  return out;
}

export function endOfDay(d: string | number | Date) {
  const out = new Date(d);
  out.setHours(23, 59, 59, 999);
  return out;
}

export function startOfMonth(d: string | number | Date) {
  const out = new Date(d);
  out.setDate(1);
  out.setHours(0, 0, 0, 0);
  return out;
}

export function endOfMonth(d: string | number | Date) {
  const out = new Date(d);
  out.setMonth(out.getMonth() + 1, 1);
  out.setHours(0, 0, 0, 0);
  out.setMilliseconds(-1);
  return out;
}

export function addDays(d: string | number | Date, n: number) {
  const out = new Date(d);
  out.setDate(out.getDate() + n);
  return out;
}

export function addMonths(d: string | number | Date, n: number) {
  const out = new Date(d);
  const targetMonth = out.getMonth() + n;
  out.setDate(1);
  out.setMonth(targetMonth);
  return out;
}

export function addWeeks(d: string | number | Date, n: number) {
  return addDays(d, n * 7);
}

export function sameDay(a: Date, b: Date) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

// Sunday of the week containing d (local).
export function startOfWeek(d: Date) {
  const out = startOfDay(d);
  out.setDate(out.getDate() - out.getDay());
  return out;
}

// 6-row month grid (42 days) starting on the Sunday that contains or
// precedes the 1st of the month. Always 42 days — month view layouts
// stay structurally identical regardless of how many days the month has.
export function monthGridDays(d: Date) {
  const start = startOfWeek(startOfMonth(d));
  const days = [];
  for (let i = 0; i < 42; i++) days.push(addDays(start, i));
  return days;
}

// Format helpers — all use Intl-free locale-agnostic output so the
// retro VT323 chrome stays stable across browsers.
export function formatMonthYear(d: Date) {
  return String(MONTH_LABELS[d.getMonth()]) + " " + String(d.getFullYear());
}

export function formatDateLong(d: Date) {
  return (
    String(WEEKDAY_LABELS[d.getDay()]) +
    ", " +
    String(MONTH_LABELS[d.getMonth()]) +
    " " +
    String(d.getDate()) +
    ", " +
    String(d.getFullYear())
  );
}

export function formatDateShort(d: Date) {
  return String(d.getMonth() + 1) + "/" + String(d.getDate());
}

export function formatDateNumeric(d: Date) {
  return `${formatDateShort(d)}/${String(d.getFullYear())}`;
}

export function formatTime(d: Date) {
  let h = d.getHours();
  const m = d.getMinutes();
  const ampm = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return String(h) + ":" + String(m).padStart(2, "0") + " " + ampm;
}

export function formatTimeRange(start: Date, end: Date, allDay: boolean) {
  if (allDay) return "All day";
  return formatTime(start) + " – " + formatTime(end);
}

// Parse a "yyyy-mm-dd" string (the value emitted by <input type="date">)
// into a Date at local midnight.
export function parseDateInput(s: string) {
  if (!s) return null;
  const [y, m, d] = s.split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d, 0, 0, 0, 0);
}

// Format a Date as "yyyy-mm-dd" for <input type="date">.
export function toDateInput(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${String(y)}-${m}-${dd}`;
}

// "HH:MM" 24h for <input type="time">.
export function toTimeInput(d: Date) {
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}

export function parseTimeInput(s: string): [number, number] {
  if (!s) return [0, 0];
  const parts = s.split(":").map(Number);
  const h = parts[0];
  const m = parts[1];
  if (h === undefined || m === undefined) throw new Error("Invalid calendar time input");
  return [h || 0, m || 0];
}
