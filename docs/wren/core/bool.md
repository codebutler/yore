# Bool

Boolean values. There are exactly two instances, `true` and `false`, written
as literals. Comparison operators return them, and `if`, `while` and the
logical operators test them — though in a condition every value counts, not
just booleans: only `false` and `null` are false (see
[control flow](help://wren:guide:control-flow)).

```wren
System.print(1 < 2)       //> true
System.print(true is Bool) //> true
```

### toString

The string representation of the value: `"true"` or `"false"`.

```wren
System.print(false.toString + "!") //> false!
```

### !

Returns the logical complement of the value.

```wren
System.print(!true)  //> false
System.print(!false) //> true
```
