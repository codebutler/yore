# Time

`Time` gives a script the wall clock and a way to wait. Wren's own
`System.clock` measures elapsed seconds, but it can't tell you the date and
it can't pause. `Time` does both. It works everywhere the Desktop Library is
loaded: Scribe, droplets, and Wrench programs.

```wren
var start = Time.now
Time.sleep(250)
System.print(Time.now >= start) //> true
```

### Time.now

The current time as milliseconds since 1 January 1970 (UTC), the same number
JavaScript's `Date.now()` returns. It is a whole [Num](help://wren:core:Num).
Use it to stamp a file or measure a long wait; for timing a loop,
`System.clock` is cheaper because it never leaves the VM.

```wren
var ms = Time.now
System.print(ms) //> 1700000000000
System.print((ms / 1000).floor) //> 1700000000
```

### Time.sleep(ms)

Pauses the script for `ms` milliseconds, then returns `null`. The script
waits without using the processor, and the rest of the desktop keeps
running. A negative or zero `ms` returns at once. `ms` must be a
[Num](help://wren:core:Num); anything else aborts with
`Expected 'Num' argument for 'ms'`.

The whole script waits, not just the current fiber: other fibers in the
same script don't run during the sleep. Bus handlers queued in the meantime
run after the script finishes (see [Bus](help://wren:desktop:Bus)).

```wren
for (i in 1..3) {
  System.print("tick %(i)")
  Time.sleep(1000)
}
//> tick 1
//> tick 2
//> tick 3
```
