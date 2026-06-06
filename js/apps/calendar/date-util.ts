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
