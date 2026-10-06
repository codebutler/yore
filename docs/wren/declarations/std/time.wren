// import "std/time" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// The desktop's clock: the time now, and a pause.
class Time {
  // The time now, as milliseconds since 1 January 1970 UTC.
  static now() as Num

  // Today's date as eight digits, year first ("20030923").
  static yyyymmdd() as String

  // Waits ms milliseconds, then carries on.
  static sleep(ms as Num)
}

// One moment in local time, read all at once so its parts always agree.
class Date {
  // The local date and time now (in the desktop's year, 2003).
  static now() as Date

  // The local date and time ms milliseconds after 1 January 1970 UTC.
  static fromEpoch(ms as Num) as Date

  // The year.
  year as Num

  // The month, 1 (January) to 12.
  month as Num

  // The day of the month, 1 to 31.
  day as Num

  // The day of the week, 0 (Sunday) to 6 (Saturday).
  weekday as Num

  // The hour, 0 to 23.
  hour as Num

  // The minute, 0 to 59.
  minute as Num

  // The second, 0 to 59.
  second as Num

  // The millisecond, 0 to 999.
  millisecond as Num

  // Milliseconds since 1 January 1970 UTC: the moment itself.
  epoch as Num
}
