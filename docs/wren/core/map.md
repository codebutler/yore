# Map

An associative collection that maps keys to values, written
`{"key": "value"}`. See [maps](help://wren:guide:maps) for a tour.

A map is a [Sequence](help://wren:core:Sequence): iterating it gives one
[MapEntry](help://wren:core:MapEntry) per key/value pair, and Sequence's
methods (`map`, `where`, `each`, …) work on those entries.

```wren
var map = {"paul": "mccartney"}
for (entry in map) {
  System.print(entry.key + " " + entry.value)  //> paul mccartney
}
```

Keys must be value types — [Num](help://wren:core:Num),
[String](help://wren:core:String), [Bool](help://wren:core:Bool),
[Null](help://wren:core:Null), [Range](help://wren:core:Range) or a
[Class](help://wren:core:Class) — so they compare by value. Values can be
anything.

The order of entries is undefined: iteration visits every key, but in no
particular order, and the order can change as the map changes. Sort the keys
yourself if you need a stable order.

### Map.new()

Creates a new empty map, the same as `{}`.

### [key]

Returns the value stored under `key`, or `null` if the map has no such key.
(A key that is present with the value `null` looks the same — use
`containsKey` to tell them apart.)

```wren
var map = {"george": "harrison", "ringo": "starr"}
System.print(map["ringo"])  //> starr
System.print(map["pete"])   //> null
```

Aborts the fiber if `key` is not a value type.

### [key]=(value)

Stores `value` under `key`, replacing any value already there.

```wren
var ages = {}
ages["ada"] = 36
ages["ada"] = 37
System.print(ages)  //> {ada: 37}
```

Aborts the fiber if `key` is not a value type:

```wren error
var map = {}
map[[1, 2]] = "list keys are not allowed" //! Key must be a value type.
```

### clear()

Removes every entry from the map.

### containsKey(key)

Returns `true` if the map has an entry for `key`, even one whose value is
`null`. Aborts the fiber if `key` is not a value type.

```wren
var map = {"a": null}
System.print(map.containsKey("a"))  //> true
System.print(map.containsKey("b"))  //> false
```

### count

The number of entries in the map.

### remove(key)

Removes `key` and its value from the map and returns the value, or `null`
if the key was not there. Aborts the fiber if `key` is not a value type.

```wren
var map = {"a": 1, "b": 2}
System.print(map.remove("a"))  //> 1
System.print(map.remove("z"))  //> null
System.print(map)              //> {b: 2}
```

### keys

A [Sequence](help://wren:core:Sequence) of the map's keys, in the map's
(undefined) order.

```wren
var map = {"x": 1, "y": 2, "z": 3}
var total = 0
for (key in map.keys) total = total + map[key]
System.print(total)  //> 6
```

### values

A [Sequence](help://wren:core:Sequence) of the map's values, in the map's
(undefined) order. A value stored under several keys appears once for each.

```wren
var map = {"x": 1, "y": 2, "z": 3}
System.print(map.values.reduce {|a, b| a + b })  //> 6
```

### toString

The map as a string: each entry as `key: value`, separated by `, ` and
wrapped in braces, in the map's (undefined) order.

```wren
System.print({"one": 1})  //> {one: 1}
```
