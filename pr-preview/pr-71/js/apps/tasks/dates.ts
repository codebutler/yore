// Pure date helpers for the Tasks app — date-only ('YYYY-MM-DD') math + human
// relative labels. No DOM / storage, so it imports cleanly under `bun test`.
// "today" is always passed in by the caller (sourced from pc-os/time `now()`,
// which pins the year), so these stay deterministic + testable. Ported verbatim
// from legacy/apps/tasks/dates.js.

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Format a Date as a local 'YYYY-MM-DD' string. */
export function toDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Parse 'YYYY-MM-DD' into a Date at local midnight, or null if invalid. */
export function parseDateStr(s: string | null | undefined): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? ""));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** A new Date n days after the given Date (date-only, local). */
export function addDays(d: Date, n: number): Date {
  const r = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  r.setDate(r.getDate() + n);
  return r;
}

/** Whole-day signed difference a − b (date-only). NaN if either is invalid. */
export function dayDiff(aStr: string, bStr: string): number {
  const a = parseDateStr(aStr);
  const b = parseDateStr(bStr);
  if (!a || !b) return NaN;
  return Math.round((a.getTime() - b.getTime()) / 86_400_000);
}

/** Human label for a due date relative to `todayStr` ('' if no/invalid date). */
export function formatDue(dueStr: string, todayStr: string): string {
  const d = parseDateStr(dueStr);
  if (!d) return "";
  const diff = dayDiff(dueStr, todayStr);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  if (diff > 1 && diff <= 6) return WEEKDAYS[d.getDay()];
  const today = parseDateStr(todayStr);
  const label = `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  if (today && d.getFullYear() !== today.getFullYear()) return `${label}, ${d.getFullYear()}`;
  return label;
}

/** Due-chip state class: 'is-overdue', 'is-today', or '' (v1 dueClass). */
export function dueClass(dueStr: string, todayStr: string): "is-overdue" | "is-today" | "" {
  const diff = dayDiff(dueStr, todayStr);
  if (Number.isNaN(diff)) return "";
  if (diff < 0) return "is-overdue";
  if (diff === 0) return "is-today";
  return "";
}
