# Maps

A map stores *entries*, each one a *key* with a *value*. Other languages call
this a dictionary or hash table. Maps are instances of
[Map](help://wren:core:Map).

Write a map as comma-separated `key: value` entries in curly braces:

```wren
var trees = {
  "maple": "Sugar Maple",
  "larch": "Alpine Larch",
  "oak":   "Red Oak"
}
System.print(trees["oak"]) //> Red Oak
System.print(trees.count)  //> 3
```

In a literal, a key can be a literal value, a variable name, or an expression
in parentheses. Values can be anything.

## Keys

Keys must be values Wren knows how to hash: numbers, strings, ranges, booleans,
`null`, or a class itself (not an instance of one). Lists, maps and instances
of your own classes can't be keys.

```wren
class Point {}
var m = {1: "one", true: "yes", null: "nothing", Point: "a class"}
m[1..3] = "a range"
System.print(m[1])      //> one
System.print(m[null])   //> nothing
System.print(m[Point])  //> a class
System.print(m[1..3])   //> a range
```

```wren error
var m = {}
m[[1, 2]] = "a list"
//! Key must be a value type
```

## Adding and looking up

The subscript setter adds an entry, or replaces the value if the key is
already there. The subscript getter returns the value, or `null` if the key is
missing.

```wren
var capitals = {}
capitals["Georgia"] = "Atlanta"
capitals["Idaho"] = "Boise"
System.print(capitals["Idaho"]) //> Boise
System.print(capitals["Maine"]) //> null
```

Since `null` can also be a stored value, use `containsKey` to tell whether a
key is present:

```wren
var capitals = {"Georgia": null}
System.print(capitals["Georgia"])             //> null
System.print(capitals.containsKey("Georgia")) //> true
System.print(capitals.containsKey("Idaho"))   //> false
```

## Removing

`remove` deletes an entry and returns its value, or `null` if the key wasn't
there. `clear()` removes everything.

```wren
var capitals = {"Georgia": "Atlanta", "Maine": "Augusta"}
System.print(capitals.remove("Maine"))      //> Augusta
System.print(capitals.containsKey("Maine")) //> false
System.print(capitals.remove("Ohio"))       //> null
capitals.clear()
System.print(capitals.count)                //> 0
```

## Iterating

A `for` loop over a map gives you each entry, a
[MapEntry](help://wren:core:MapEntry) with `key` and `value`. `keys` and
`values` are sequences of just the keys or just the values.

The order is **not defined**: every entry appears exactly once, but not
necessarily in the order you added them.

```wren
var birds = {
  "Arizona": "Cactus Wren",
  "Hawaii": "Nene",
  "Ohio": "Northern Cardinal"
}

for (entry in birds) {
  System.print("The state bird of %(entry.key) is %(entry.value).")
}

for (state in birds.keys) {
  System.print(state + ": " + birds[state])
}
```

When order matters, keep the keys in a list of their own and walk that, or
sort number keys:

```wren
var squares = {3: 9, 1: 1, 2: 4}
var keys = squares.keys.toList
keys.sort()
for (k in keys) System.print("%(k) -> %(squares[k])")
//> 1 -> 1
//> 2 -> 4
//> 3 -> 9
```
