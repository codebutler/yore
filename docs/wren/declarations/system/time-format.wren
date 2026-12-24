// import "system/time-format" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record TimeTextOptions {
  seconds as Bool or Null
}

// How the user reads the time: with twelve hours or with twenty-four.
class TimeFormat {
  // What the user chose: "12", "24", or "auto" for what their language has.
  static hourChoice() as "auto" or "12" or "24"

  // Chooses the clock's hours for every program.
  static setHourChoice(choice as "auto" or "12" or "24")

  // Whether times are written with twelve hours, and AM or PM.
  static usesTwelveHours() as Bool

  // The time of day of a moment (milliseconds since 1970): "2:05 PM" or
  // "14:05".
  static timeText(ms as Num) as String

  // The time of day of a moment (milliseconds since 1970): "2:05 PM" or
  // "14:05".
  static timeText(ms as Num, options as TimeTextOptions) as String

  // The day and the time of a moment (milliseconds since 1970), as the user's
  // language writes them.
  static dateTimeText(ms as Num) as String

  // Calls handler each time the user chooses other hours.
  static onHoursChange(handler as Fn())
}
