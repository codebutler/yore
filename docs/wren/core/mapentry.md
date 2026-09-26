# MapEntry

One key/value pair from a [Map](help://wren:core:Map). Iterating a map gives
a `MapEntry` for each entry, so a loop can read both halves at once. The
entry is a snapshot: it is read-only, and changing the map afterwards does
not change it.

```wren
var map = {"paul": "mccartney"}
for (entry in map) {
  System.print(entry.type)   //> MapEntry
  System.print(entry)        //> paul:mccartney
}
```

### MapEntry.new(key, value)

Creates an entry holding `key` and `value`. You rarely need this — maps make
their own entries when iterated.

```wren
var e = MapEntry.new("a", 1)
System.print(e.key)    //> a
System.print(e.value)  //> 1
```

### key

The entry's key.

### value

The entry's value.

### toString

The entry as `key:value` — both halves' `toString`s joined by a colon, with
no space.
