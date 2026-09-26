# Computed

A `Computed` is the value [Signal.computed](help://ref:std/signal:Signal)
returns: worked out from other signals, and worked out again when one of
them changes. It reads like a signal; it cannot be set.

```wren
import "std/signal" for Signal
var items = Signal.new(["milk", "eggs"])
var count = Signal.computed { items.value.count }
items.value = items.value + ["bread"]
System.print(count.value) //> 3
```

### get

The value, worked out again first if a signal it read has changed. Read
inside another computed or an effect, it makes that computation depend on
this one. `value` is the same.

### value

The value (the same as `get`).

### toString

The computed and its value, as text.
