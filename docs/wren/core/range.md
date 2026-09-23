# Range

A range of numbers from a start point to an end point, made with the `..`
(inclusive) and `...` (exclusive) operators on [Num](help://wren:core:Num).
See [values](help://wren:guide:values).

A range is a [Sequence](help://wren:core:Sequence). Iterating it starts at
`from` and steps by one toward `to`, so ranges are the usual way to count in
a `for` loop, and Sequence's methods (`map`, `where`, `toList`, …) work on
them. A range can run backwards, and it steps by exactly one even when the
endpoints have fractions.

```wren
for (i in 1..3) System.print(i)
//> 1
//> 2
//> 3
System.print((4..2).toList)    //> [4, 3, 2]
System.print((0...3).toList)   //> [0, 1, 2]
System.print((1.5..3).toList)  //> [1.5, 2.5]
```

Ranges are value types: two ranges with the same endpoints and inclusivity
are equal, and a range can be a [Map](help://wren:core:Map) key. Lists and
strings accept a range as a subscript to take a slice.

```wren
System.print(1..3 == 1..3)          //> true
System.print("hello"[1..3])         //> ell
System.print([1, 2, 3, 4][1...3])   //> [2, 3]
```

### from

The starting point of the range. A range may run backwards, so this can be
greater than `to`.

```wren
System.print((3..5).from)  //> 3
System.print((4..2).from)  //> 4
```

### to

The end point of the range. An inclusive range includes it; an exclusive one
stops just short of it.

```wren
System.print((3..5).to)  //> 5
System.print((4..2).to)  //> 2
```

### min

The lower of `from` and `to`.

```wren
System.print((3..5).min)  //> 3
System.print((4..2).min)  //> 2
```

### max

The higher of `from` and `to`.

```wren
System.print((3..5).max)  //> 5
System.print((4..2).max)  //> 4
```

### isInclusive

Whether the range includes `to` — `true` for `..`, `false` for `...`. The
start, `from`, is always included.

```wren
System.print((3..5).isInclusive)   //> true
System.print((3...5).isInclusive)  //> false
```

### toString

The range as it would be written: `from`, then `..` or `...`, then `to`.

```wren
System.print(1..3)     //> 1..3
System.print(0...10)   //> 0...10
```
