# Class

Classes are objects too. Every class — `Num`, `List`, or one you declare —
is an instance of `Class`, so you can store it in a variable, pass it to a
method, and ask it for its name or superclass. See
[classes](help://wren:guide:classes) for how to declare one.

```wren
class Crustacean {}
class Crab is Crustacean {}

var kind = Crab
System.print(kind.name)       //> Crab
System.print(kind.supertype)  //> Crustacean
```

Each class also has a *metaclass* holding its static methods; `Crab.type` is
`Crab metaclass`.

### name

The name of the class, as a string.

```wren
System.print(Num.name)   //> Num
System.print(Num.type.name)  //> Num metaclass
```

### supertype

The superclass of this class. A class declared without `is` inherits
`Object`; `Object` itself is the root and has no supertype, so it returns
`null`.

```wren
class Crustacean {}
class Crab is Crustacean {}

System.print(Crab.supertype)        //> Crustacean
System.print(Crustacean.supertype)  //> Object
System.print(Object.supertype)      //> null
```

### admits(value)

Whether a type annotation naming this class admits `value`: by default,
whether `value` is an instance of the class or of a subclass, the same as
`value is` the class. A Wrench run with Check types tests each annotated
parameter and result with it.

```wren
class Crustacean {
  construct new() {}
}
class Crab is Crustacean {
  construct new() {}
}

System.print(Crustacean.admits(Crab.new()))  //> true
System.print(Crab.admits(1))                 //> false
```

A class can admit more by defining `static admits(value)`. A desktop value
class that has a record twin (a `SidebarGroup`) admits a Map with the
record's keys, so a method declared `as SidebarGroup` may return a Map
literal.

```wren
class Point {
  static admits(value) { value is Point || value is Map }
}

System.print(Point.admits({"x": 1}))  //> true
```

### toString

The name of the class — the same string as `name`, so printing a class prints
its name.

### attributes

The runtime attributes attached to the class and its methods, or `null` if it
has none.

Only attributes written with `#!` are kept at runtime; plain `#` attributes are
read by the compiler and then discarded. The result has two properties:

- `self` — the class's own attributes.
- `methods` — a map from method signature (`draw()`, `static make()`,
  `name=(_)`) to that method's attributes. Methods with no attributes are
  absent.

Each of these is a map from *group* to a map from key to a list of values
(a key may repeat, so values are always lists). Attributes written outside a
group are under the `null` group; a key with no value has `[null]`.

```wren
class Plain {}
System.print(Plain.attributes)  //> null

#!author = "Ada"
#!tags(color = "red")
class Sheet {
  #!pinned
  draw() {}
}

var attrs = Sheet.attributes
System.print(attrs.self[null]["author"])      //> [Ada]
System.print(attrs.self["tags"]["color"])     //> [red]
System.print(attrs.methods["draw()"][null])   //> {pinned: [null]}
```

A key can repeat, and a group can hold several keys:

```wren
#!tags(color = "red", size = 3, color = "blue")
class Swatch {
  #!doc(summary = "makes one", since = 2)
  static make() {}
}

var tags = Swatch.attributes.self["tags"]
System.print(tags["color"])  //> [red, blue]
System.print(tags["size"])   //> [3]
var doc = Swatch.attributes.methods["static make()"]["doc"]
System.print(doc["summary"])  //> [makes one]
System.print(doc["since"])    //> [2]
```
