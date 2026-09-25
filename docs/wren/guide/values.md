# Values

Values are the built-in building blocks: booleans, numbers, strings, ranges
and `null`. You write them as *literals*. They are all immutable: the number
`3` is always `3`, and a string is never changed in place.

## Booleans

There are two booleans, `true` and `false`. Their class is
[Bool](help://wren:core:Bool).

```wren
System.print(true)      //> true
System.print(!true)     //> false
System.print(1 < 2)     //> true
System.print(true.type) //> Bool
```

## Numbers

Wren has one number type: double-precision floating point. Integers and
fractions are the same kind of value, an instance of
[Num](help://wren:core:Num).

```wren
System.print(1234)           //> 1234
System.print(-5678)          //> -5678
System.print(3.14159)        //> 3.14159
System.print(1.0)            //> 1
System.print(0.0314159e02)   //> 3.14159
System.print(314.159e-02)    //> 3.14159
System.print(0xcaffe2)       //> 13303778
```

`System.print` shows up to 14 significant digits, switches to exponent form
for very large or small numbers, and prints division by zero as `infinity`.

```wren
System.print(10 / 4)          //> 2.5
System.print(1 / 3)           //> 0.33333333333333
System.print(1e20)            //> 1e+20
System.print(1 / 0)           //> infinity
System.print((0 / 0).isNan)   //> true
```

Numbers have methods for math, rounding and conversion:

```wren
System.print(2.pow(10))                //> 1024
System.print(16.sqrt)                  //> 4
System.print(3.7.floor)                //> 3
System.print((-3.2).abs)               //> 3.2
System.print(7 % 3)                    //> 1
System.print(Num.fromString("12") + 1) //> 13
System.print(Num.fromString("abc"))    //> null
```

See [Num](help://wren:core:Num) for the full list.

## Strings

A string holds text. Write one in double quotes. Strings support escapes,
`%(…)` interpolation and triple-quoted raw literals.

```wren
var name = "Wren"
System.print("Hello, %(name)") //> Hello, Wren
```

[Strings](help://wren:guide:strings) covers them in full.

## Ranges

A range is a run of consecutive numbers. There's no special literal; the
number operators `..` and `...` make one. `..` includes the end and `...`
leaves it out.

```wren
System.print((3..8).toList)  //> [3, 4, 5, 6, 7, 8]
System.print((4...6).toList) //> [4, 5]
```

Ranges drive [`for` loops](help://wren:guide:control-flow), and they slice
lists and strings when you pass one to a subscript:

```wren
var list = ["a", "b", "c", "d", "e"]
System.print(list[1..3]) //> [b, c, d]

var string = "hello wren"
System.print(string[-4..-1]) //> wren
```

Their class is [Range](help://wren:core:Range).

## Null

`null` means "no value". It is the only instance of
[Null](help://wren:core:Null). A method or function that doesn't return
anything returns `null`.

```wren
var f = Fn.new {
  var unused = 1
}
System.print(f.call())    //> null
System.print(null.type)   //> Null
```

`null` and `false` are the only values that count as false in a condition.
See [Control Flow](help://wren:guide:control-flow).
