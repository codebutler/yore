// import "std/timers" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record TimerSpec {
  interval as Num
  once as Bool or Null
  enabled as Bool or Null
}

// Runs code later, or again and again, while the rest of the program carries
// on.
class Timers {
  // Runs fn every ms milliseconds (more than 0), starting ms from now, until
  // it is cancelled.
  static every(ms as Num, fn as Fn()) as Timer

  // Runs fn once, ms milliseconds from now (0 or more).
  static after(ms as Num, fn as Fn()) as Timer
}

// A timer: it ticks every `interval` milliseconds while enabled, and tells
// its `onTick` blocks. `Timers.every` and `Timers.after` make one; so does
// `Timer.new({"interval": 1000})`, and a Wrench form's component tray.
class Timer {
  // Makes a timer from its spec: `Timer.new({"interval": 1000})` ticks every
  // second from now; `"once": true` ticks once; `"enabled": false` waits.
  construct new(spec as TimerSpec)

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

  // The timer ticked.
  onTick(fn as Fn(TimerTickEvent))
}

// What a Timer's Tick event carries.
class TimerTickEvent(of T as Timer) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
