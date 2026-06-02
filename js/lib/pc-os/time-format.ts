// Pure Intl-based time/date formatters. No host imports — headless-importable
// under bun test. All functions take epoch milliseconds and return en-US strings
// pinned to the locale the site uses. Module-level frozen formatters amortize
// Intl construction across calls.

const _timeBase = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

const _timeSecs = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  hour12: true,
});

const _dateBase = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

const _monthYear = new Intl.DateTimeFormat("en-US", {
  month: "long",
  year: "numeric",
});

/**
 * Formats epoch milliseconds as a 12-hour clock string.
 *
 * @param ms - Epoch milliseconds.
 * @param opts.seconds - Include seconds in the output (default false).
 * @returns e.g. "3:05 PM" or "3:05:09 PM".
 */
export function formatTime(ms: number, opts?: { seconds?: boolean }): string {
  return opts?.seconds ? _timeSecs.format(ms) : _timeBase.format(ms);
}

/**
 * Formats epoch milliseconds as a short date string.
 *
 * @param ms - Epoch milliseconds.
 * @param opts.comma - Include the comma after the day number (default false,
 *   matching taskbar parity: "Jun 2 2003" not "Jun 2, 2003").
 * @returns e.g. "Jun 2 2003" (default) or "Jun 2, 2003" (comma: true).
 */
export function formatDate(ms: number, opts?: { comma?: boolean }): string {
  const s = _dateBase.format(ms);
  return opts?.comma ? s : s.replace(", ", " ");
}

/**
 * Formats epoch milliseconds as a full month + year string.
 *
 * @param ms - Epoch milliseconds.
 * @returns e.g. "January 2003".
 */
export function formatMonthYear(ms: number): string {
  return _monthYear.format(ms);
}
