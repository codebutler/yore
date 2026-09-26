// System "current date" with the year pinned to 2003 — the site reads as
// the early-2000s web, so anything that shows a date to the user or builds
// a date-stamped URL (taskbar clock, Browser → Wayback Machine) goes
// through here.
//
// Time-of-day fields are left alone; only the calendar year is rewritten.

const PINNED_YEAR = 2003;

export function now() {
  const d = new Date();
  d.setFullYear(PINNED_YEAR);
  return d;
}

export function yyyymmdd() {
  const d = now();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}${mm}${dd}`;
}
