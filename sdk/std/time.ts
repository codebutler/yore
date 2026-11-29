// System "current date" with the year pinned to 2003 — the site reads as
// the early-2000s web, so anything that shows a date to the user or builds
// a date-stamped URL (taskbar clock, Browser → Wayback Machine) goes
// through here.
//
// Time-of-day fields are left alone; only the calendar year is rewritten.

/**
 * The desktop's clock: the time now, and a pause.
 *
 * The desktop's calendar reads 2003: every date this clock gives is in that
 * year, with the real month, day and time of day. `Date` reads one moment's
 * parts all at once.
 *
 * @example
 * ```wren
 * import "std/time" for Time
 * var start = Time.now()
 * Time.sleep(20)
 * System.print(Time.now() - start >= 20) //> true
 * ```
 *
 * @wren-service
 */

const PINNED_YEAR = 2003;

/** The time now with the calendar year pinned to 2003: every reading of
 *  the clock goes through here, so a test can replace it in one place. */
function pinnedDate(): Date {
  const d = new Date();
  d.setFullYear(PINNED_YEAR);
  return d;
}

/**
 * The time now, as milliseconds since 1 January 1970 UTC.
 *
 * Subtract two readings to time something. The year is the desktop's (2003);
 * `Date.now()` reads the moment's parts.
 *
 * @example
 * ```wren
 * import "std/time" for Time
 * System.print(Time.now() > 0) //> true
 * ```
 */
export function now(): number {
  return pinnedDate().getTime();
}

/**
 * Today's date as eight digits, year first ("20030923").
 *
 * @example
 * ```wren
 * import "std/time" for Time
 * System.print(Time.yyyymmdd().count) //> 8
 * ```
 */
export function yyyymmdd(): string {
  const d = pinnedDate();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${String(yyyy)}${mm}${dd}`;
}

// Keep foreign numeric coercion inside the promise executor, where invalid
// conversions reject the pause rather than throwing from its caller.
function pauseMilliseconds(value: unknown): number {
  return Math.max(0, Number(value) || 0);
}

/**
 * Waits ms milliseconds, then carries on.
 *
 * The script pauses; everything else (other windows, a Wrench program's
 * other events) keeps running. A negative or missing time waits not at all.
 *
 * @example
 * ```wren
 * import "std/time" for Time
 * System.print("one")   //> one
 * Time.sleep(10)
 * System.print("two")   //> two
 * ```
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, pauseMilliseconds(ms)));
}

/**
 * One moment in local time, read all at once so its parts always agree.
 *
 * A clock that read the hour and then the minute could draw 10:59 as 10:00;
 * a Date's fields all come from one reading.
 *
 * @example
 * ```wren
 * import "std/time" for Date
 * var d = Date.fromEpoch(0)
 * System.print(d.epoch) //> 0
 * ```
 *
 * @wren-name Date
 */
export class LocalDate {
  /** The year. */
  readonly year: number;
  /** The month, 1 (January) to 12. */
  readonly month: number;
  /** The day of the month, 1 to 31. */
  readonly day: number;
  /** The day of the week, 0 (Sunday) to 6 (Saturday). */
  readonly weekday: number;
  /** The hour, 0 to 23. */
  readonly hour: number;
  /** The minute, 0 to 59. */
  readonly minute: number;
  /** The second, 0 to 59. */
  readonly second: number;
  /** The millisecond, 0 to 999. */
  readonly millisecond: number;
  /** Milliseconds since 1 January 1970 UTC: the moment itself. */
  readonly epoch: number;

  private constructor(d: Date) {
    this.year = d.getFullYear();
    this.month = d.getMonth() + 1;
    this.day = d.getDate();
    this.weekday = d.getDay();
    this.hour = d.getHours();
    this.minute = d.getMinutes();
    this.second = d.getSeconds();
    this.millisecond = d.getMilliseconds();
    this.epoch = d.getTime();
  }

  /**
   * The local date and time now (in the desktop's year, 2003).
   *
   * @example
   * ```wren
   * import "std/time" for Date
   * var d = Date.now()
   * System.print(d.year) //> 2003
   * ```
   */
  static now(): LocalDate {
    return new LocalDate(pinnedDate());
  }

  /**
   * The local date and time ms milliseconds after 1 January 1970 UTC.
   *
   * The inverse of `epoch`: `Date.fromEpoch(Time.now())` is the same moment
   * as `Date.now()`.
   *
   * @example
   * ```wren
   * import "std/time" for Date
   * System.print(Date.fromEpoch(86400000).epoch) //> 86400000
   * ```
   */
  static fromEpoch(ms: number): LocalDate {
    return new LocalDate(new Date(ms));
  }
}
