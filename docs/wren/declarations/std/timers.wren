// import "std/timers" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// Runs code later, or again and again, while the rest of the program carries
// on.
class Timers {
  // Runs fn every ms milliseconds (more than 0), starting ms from now, until
  // it is cancelled.
  static every(ms as Num, fn as Fn()) as TimerHandle

  // Runs fn once, ms milliseconds from now (0 or more).
  static after(ms as Num, fn as Fn()) as TimerHandle
}

// A timer `Timers.every` or `Timers.after` made: pause it, change its pace,
// or cancel it.
class TimerHandle {
  // Its milliseconds. Setting it starts the wait again from now.
  interval as Num

  // Its milliseconds. Setting it starts the wait again from now.
  interval=(value as Num)

  // false pauses it; true starts it again from now. A cancelled or finished
  // timer reads false.
  enabled as Bool

  // false pauses it; true starts it again from now. A cancelled or finished
  // timer reads false.
  enabled=(value as Bool)

  // Stops it for good.
  cancel()
}
