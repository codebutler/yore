# Control Flow

Branches decide whether code runs; loops run it more than once.

## Truth

Every condition tests one value:

- `false` is false.
- `null` is false.
- Everything else is true, including `0`, `""` and empty lists.

```wren
if (0) System.print("0 is true")   //> 0 is true
if ("") System.print("so is \"\"") //> so is ""
if (null) System.print("never")
```

## If statements

`if` runs a statement or a [block](help://wren:guide:syntax) when its
condition is true. `else` runs when it isn't. Chain conditions with
`else if`.

```wren
var ready = null
if (ready == true) {
  System.print("go")
} else if (ready == false) {
  System.print("not ready")
} else {
  System.print("not sure") //> not sure
}
```

A single statement needs no braces:

```wren
var ready = true
if (ready) System.print("go") else System.print("wait") //> go
```

## Logical operators

`&&` and `||` short-circuit: they evaluate the right side only when they need
to, and they return one of their operands rather than a plain boolean.

`&&` returns the left side if it is false, otherwise the right side.
`||` returns the left side if it is true, otherwise the right side.

```wren
System.print(false && 1) //> false
System.print(1 && 2)     //> 2
System.print(false || 1) //> 1
System.print(1 || 2)     //> 1
```

`||` is a handy way to supply a default:

```wren
var name = null
System.print(name || "Anonymous") //> Anonymous
```

## The conditional operator

`condition ? then : else` is an `if` that produces a value.

```wren
System.print(1 != 2 ? "math is sane" : "math is broken") //> math is sane
```

## While statements

`while` repeats its body as long as the condition holds.

```wren
var n = 27
var steps = 0
while (n != 1) {
  if (n % 2 == 0) {
    n = n / 2
  } else {
    n = 3 * n + 1
  }
  steps = steps + 1
}
System.print(steps) //> 111
```

## For statements

`for` walks a sequence: a list, a range, a string, a map, or anything that
follows the iterator protocol below. The loop variable is new for each pass
and exists only in the body.

```wren
for (beatle in ["george", "john", "paul", "ringo"]) {
  System.print(beatle)
}
//> george
//> john
//> paul
//> ringo
```

The sequence expression runs once, before the first pass.

## Numeric ranges

Loop over numbers with a [range](help://wren:guide:values). `..` includes the
end; `...` stops before it.

```wren
for (i in 1..3) System.print(i)
//> 1
//> 2
//> 3
for (i in 0...2) System.print(i)
//> 0
//> 1
```

## Break and continue

`break` leaves the nearest `for` or `while` loop at once. `continue` skips to
the next pass.

```wren
for (i in [1, 2, 3, 4]) {
  if (i == 3) break
  System.print(i)
}
//> 1
//> 2
```

```wren
for (i in [1, 2, 3, 4]) {
  if (i == 2) continue
  System.print(i)
}
//> 1
//> 3
//> 4
```

## Returning early from a script

A `return` at the top level of a script stops the script.

```wren
for (i in 1..3) {
  if (i == 2) return
  System.print(i) //> 1
}
System.print("not reached")
```

## The iterator protocol

`for` doesn't know about lists or ranges. It calls two methods on the
sequence. This loop:

```wren
for (i in 1..3) System.print(i)
//> 1
//> 2
//> 3
```

runs roughly like this:

```wren
var seq = 1..3
var iter = null
while (iter = seq.iterate(iter)) {
  var i = seq.iteratorValue(iter)
  System.print(i)
}
//> 1
//> 2
//> 3
```

`iterate(iterator)` receives the previous iterator (`null` the first time) and
returns the next one, or `false` when there are no more elements.
`iteratorValue(iterator)` returns the element for that iterator.

Give your own class these two methods and `for` can walk it. Inherit from
[Sequence](help://wren:core:Sequence) as well and you get `map`, `where`,
`toList` and the rest for free.

```wren
class Countdown is Sequence {
  construct new(from) { _from = from }
  iterate(i) {
    if (i == null) return _from
    if (i <= 1) return false
    return i - 1
  }
  iteratorValue(i) { i }
}

for (n in Countdown.new(3)) System.print(n)
//> 3
//> 2
//> 1
System.print(Countdown.new(4).toList) //> [4, 3, 2, 1]
```
