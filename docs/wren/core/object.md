# Object

`Object` is the root of Wren's class hierarchy. Every value — numbers,
strings, `null`, functions, classes, and instances of your own classes —
inherits the members on this page, so they are documented once here rather
than on every class.

```wren
class Point {
  construct new(x, y) {
    _x = x
    _y = y
  }
}

var p = Point.new(1, 2)
System.print(p)             //> instance of Point
System.print(p.type)        //> Point
System.print(p is Object)   //> true
```

### Object.same(obj1, obj2)

Returns `true` if `obj1` and `obj2` are the same, using Wren's built-in
equality. [Value types](help://wren:guide:values) — numbers, strings,
booleans, `null` and ranges — compare by value; every other object is only
the same as itself.

This is what `==` does on `Object`, except that a class cannot override it.
Use it when you need the built-in answer even for a class that defines its
own `==`:

```wren
class Always {
  construct new() {}
  ==(other) { true }
}

var a = Always.new()
System.print(a == 3)             //> true
System.print(Object.same(a, 3))  //> false
System.print(Object.same(a, a))  //> true
```

### Object.hash(obj)

Returns a number that agrees with `Object.same`: two objects that are the
same give the same number. An object compared by reference (a list, a map,
an instance of your class) has a number of its own for as long as it lives,
so the number can stand for the object as a map key, which a map cannot
take directly. A value type gives a hash of its value, which other values
may share: check `Object.same` on a match.

```wren
var a = [1]
var b = [1]
var seen = {}
seen[Object.hash(a)] = "a"
System.print(seen[Object.hash(a)])            //> a
System.print(seen.containsKey(Object.hash(b))) //> false
```

### !

Returns `false`. Every object is true in a condition except `false` and
`null` (see [control flow](help://wren:guide:control-flow)), so `!` on any
other value is `false`.

```wren
System.print(!0)     //> false
System.print(!"")    //> false
System.print(![])    //> false
```

### ==(other)

Returns `true` if this object equals `other` under built-in equality: value
types compare by value, everything else by identity — two lists with the same
elements are still two different lists.

```wren
System.print("ab" == "a" + "b")  //> true
System.print(1..3 == 1..3)       //> true
System.print([1] == [1])         //> false
```

A class may override `==` to define its own equality.

### !=(other)

Returns `true` if this object does not equal `other` under built-in equality —
the opposite of `==`. Overriding `==` in a class does not change `!=`; override
both if you want them to agree.

### is(class)

Returns `true` if this object's class is `class` or inherits from it.

```wren
System.print(123 is Num)      //> true
System.print("s" is Num)      //> false
System.print(null is String)  //> false
System.print([] is List)      //> true
System.print([] is Sequence)  //> true
```

Aborts the fiber if `class` is not a class:

```wren error
System.print(1 is 2) //! Right operand must be a class.
```

### toString

A string representation of the object. The default is `instance of` followed
by the class name; the core classes override it (`123`, `[1, 2]`, `true`), and
your own classes can too.

`System.print`, `System.write` and string interpolation call `toString` to
turn a value into text. If an override returns something other than a string,
they print `[invalid toString]` instead.

```wren
class Temperature {
  construct new(degrees) { _degrees = degrees }
  toString { "%(_degrees)°" }
}

System.print(Temperature.new(21))  //> 21°
System.print("It is %(Temperature.new(18)) out")  //> It is 18° out
```

### type

The [Class](help://wren:core:Class) of the object.

```wren
System.print(1.type)       //> Num
System.print("hi".type)    //> String
System.print(Num.type)     //> Num metaclass
```
