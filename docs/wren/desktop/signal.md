# Signal

A `Signal` is a value that can change, and the things that read it follow
it. It is the Wren face of the toolkit's own signals (`sdk/std/signal.ts`),
name for name: `Signal.new` is TypeScript's `signal`, and `computed`,
`effect`, `untrack`, `root`, `onCleanup` and `mapArray` are the same
functions. It runs inside your program, so a computed value is up to date
the moment its signal changes.

```wren
import "std/signal" for Signal
var count = Signal.new(1)
var double = Signal.computed { count.value * 2 }
Signal.effect { System.print("double is %(double.value)") } //> double is 2
count.value = 5 //> double is 10
```

A widget follows a signal with `bind<Property>(signal)`, and a container
makes one child per item of a list with `each(signal) {|item| … }`:
`Label.new().bindText(Signal.computed { "%(todos.value.count) left" })`.

A signal changes when it is set to a different value. A List or Map is
compared by identity, so set a new one (`todos.value = todos.value + [item]`)
rather than changing the old one in place.

### Signal.new(initial)

Makes a signal holding `initial`.

```wren
import "std/signal" for Signal
var name = Signal.new("Ada")
System.print(name.value) //> Ada
```

### get

The value. Read inside a computed or an effect, it makes that computation
depend on this signal. `value` is the same.

### value

The value (the same as `get`).

### set(value)

Changes the value. Every computed and effect that read it runs again
(right away, once the change is done); setting the value it already has
changes nothing. `value = x` is the same.

```wren
import "std/signal" for Signal
var n = Signal.new(1)
Signal.effect { System.print(n.value) } //> 1
n.set(2) //> 2
n.set(2)
```

### value=(value)

Changes the value (the same as `set`).

### toString

The signal and its value, as text.

### Signal.computed(fn)

A value worked out by `fn` from other signals, and worked out again when
they change. Returns a [Computed](help://ref:std/signal:ReadSignal).

```wren
import "std/signal" for Signal
var first = Signal.new("Ada")
var last = Signal.new("Lovelace")
var full = Signal.computed { "%(first.value) %(last.value)" }
last.value = "King"
System.print(full.value) //> Ada King
```

### Signal.computed(fn, label)

The same, with a name. When a formula reaches itself through what it reads,
the error names the formulas on the way round.

```wren
import "std/signal" for Signal
var a = null
var b = null
a = Signal.computed(Fn.new { b.value + 1 }, "a")
b = Signal.computed(Fn.new { a.value + 1 }, "b")
var f = Fiber.new { a.value }
f.try()
System.print(f.error) //> CycleError: a → b → a
```

### Signal.effect(fn)

Runs `fn` now, and again whenever a signal it read changes. Returns a `Fn`
that stops it.

A change is two-phase: setting a signal first marks everything that read it
— a computed goes stale, an effect is queued — and then the queued effects
run, once each, when the change is done. So an effect that reads two
computeds of one signal sees both up to date, and runs once.

```wren
import "std/signal" for Signal
var a = Signal.new(1)
var double = Signal.computed { a.value * 2 }
var plusOne = Signal.computed { a.value + 1 }
Signal.effect { System.print("%(double.value) %(plusOne.value)") } //> 2 2
a.value = 5 //> 10 6
```

A formula (a computed working itself out) may not change a cell: setting a
signal inside one is an error. Change things from handlers and effects.

```wren
import "std/signal" for Signal
var n = Signal.new(0)
var stop = Signal.effect { System.print("n = %(n.value)") } //> n = 0
n.value = 1 //> n = 1
stop.call()
n.value = 2
```

### Signal.effect(fn, label)

The same, with a name for the engine's messages.

### Signal.batch(fn)

Runs `fn` as one change: every signal set inside it changes at once, and the
effects they would each have run run once, after `fn` returns.

```wren
import "std/signal" for Signal
var first = Signal.new("Ada")
var last = Signal.new("Lovelace")
Signal.effect { System.print("%(first.value) %(last.value)") } //> Ada Lovelace
Signal.batch {
  first.value = "Grace"
  last.value = "Hopper"
} //> Grace Hopper
```

### Signal.untrack(fn)

Runs `fn` and returns what it returns; the signals it reads do not make the
computation around it depend on them.

```wren
import "std/signal" for Signal
var a = Signal.new(1)
var b = Signal.new(10)
Signal.effect { System.print(a.value + Signal.untrack { b.value }) } //> 11
b.value = 20
a.value = 2 //> 22
```

### Signal.root(fn)

Runs `fn` in a scope of its own. `fn` gets a `Fn` that disposes everything
made inside the scope: its effects stop and their cleanups run.

```wren
import "std/signal" for Signal
var n = Signal.new(0)
Signal.root {|dispose|
  Signal.effect { System.print(n.value) } //> 0
  dispose.call()
}
n.value = 1
```

### Signal.onCleanup(fn)

Runs `fn` when the effect or root around it runs again or is disposed:
where a computation lets go of what it set up.

```wren
import "std/signal" for Signal
var n = Signal.new(0)
Signal.effect {
  var seen = n.value
  Signal.onCleanup { System.print("leaving %(seen)") }
}
n.value = 1 //> leaving 0
```

### Signal.mapArray(list, map)

A keyed map over a list: `list` is a `Fn` returning the current list, and
the `Fn` this returns maps it. An item kept by identity keeps what `map`
made of it; only new items run `map`, and a removed item's scope is
disposed. It is what `each` builds on.

```wren
import "std/signal" for Signal
var a = {"n": 1}
var items = Signal.new([a])
var rows = Signal.mapArray(Fn.new { items.value }) {|item| "row %(item["n"])" }
items.value = [a, {"n": 2}]
System.print(rows.call()) //> [row 1, row 2]
```
