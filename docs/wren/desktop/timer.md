# Timer

`Timer` runs a block of code later, or again and again, while the rest of the
program carries on. It works everywhere the Desktop Library is loaded:
Scribe, droplets, and Wrench programs.

```wren
Timer.after(0) { System.print("a moment later") }
System.print("right away") //> right away
//> a moment later
```

Each call returns a [TimerHandle](help://wren:desktop:TimerHandle): keep it to
pause the timer, change its pace, or cancel it.

A block runs only when the script is not busy: a timer never interrupts code
that is already running. In a Wrench program a tick runs like an event on the
form whose code made the timer, one at a time with the rest; the timer stops
when that form unloads, and every timer stops when the program ends. A tick
that comes while the last one is still waiting to run is dropped, so a slow
block never piles up a queue of ticks.

### Timer.every(ms, fn)

Runs `fn` every `ms` milliseconds, starting `ms` from now, until it is
cancelled. `ms` must be more than 0.

```wren
var left = 3
var countdown = null
countdown = Timer.every(10) {
  System.print(left)
  left = left - 1
  if (left == 0) countdown.cancel()
}
```

### Timer.after(ms, fn)

Runs `fn` once, `ms` milliseconds from now. `ms` may be 0: the block runs as
soon as the script is free. Cancel the handle to stop it from running at all.

```wren
var t = Timer.after(0) { System.print("never") }
t.cancel()
Timer.after(0) { System.print("later") }
System.print("first") //> first
//> later
```
