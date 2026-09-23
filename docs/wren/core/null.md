# Null

`null` is the one instance of `Null`: the value that means "no value". A
variable declared without an initializer holds it, a method or function that
ends without returning a value returns it, and many lookups return it when
there is nothing to find (a missing map key, a string `Num.fromString` cannot
parse). In a condition `null` counts as false (see
[control flow](help://wren:guide:control-flow)).

```wren
var nothing
System.print(nothing)                //> null
System.print({"a": 1}["b"])          //> null
System.print(nothing is Null)        //> true
```

### !

Returns `true`, since `null` counts as false.

```wren
System.print(!null) //> true
```

### toString

The string `"null"`.

```wren
System.print("value: " + null.toString) //> value: null
```
