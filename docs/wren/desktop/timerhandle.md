# TimerHandle

A `TimerHandle` is one timer that [Timer.every](help://wren:desktop:Timer) or
[Timer.after](help://wren:desktop:Timer) made. Keep it in a variable (in
Wrench, a field of the form) to pause the timer, change its pace, or cancel
it.

```wren
var ticks = Timer.every(1000) { System.print("tick") }
ticks.enabled = false   // paused
ticks.interval = 500    // twice as fast when it runs again
ticks.enabled = true    // counting again, from now
ticks.cancel()          // gone for good
```

### interval

The timer's milliseconds. Setting it starts the wait again from now. An
`every` timer needs more than 0; an `after` timer 0 or more.

```wren
var t = Timer.every(250) { }
System.print(t.interval) //> 250
t.cancel()
```

### interval=(value)

Sets `interval`.

### enabled

`true` while the timer is waiting to run. `false` once it is paused, cancelled,
or (for `after`) once it has run.

```wren
var t = Timer.after(1000) { }
System.print(t.enabled) //> true
t.cancel()
System.print(t.enabled) //> false
```

### enabled=(value)

`false` pauses the timer; `true` starts it again, the whole `interval` from
now.

### cancel()

Stops the timer for good. A cancelled timer's block never runs again, and
setting `enabled` does not bring it back.
