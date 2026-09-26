# Classes

Every value in Wren is an object, and every object is an instance of a class.
Even `true` is an object, an instance of [Bool](help://wren:core:Bool). A
class holds *methods* (behavior) and describes the *fields* (state) that each
instance stores.

## Defining a class

```wren
class Unicorn {}
System.print(Unicorn) //> Unicorn
```

Class names are capitalized by convention, and the capital letter matters (see
Implicit this, below). Don't reuse a name pc already defines, such
as `Time` or `Text`; see [Variables](help://wren:guide:variables).

## Methods

A method has a name, a parameter list and a body.

```wren
class Unicorn {
  construct new() {}

  prance() {
    System.print("The unicorn prances.")
  }

  prance(where) {
    System.print("The unicorn prances in %(where).")
  }

  prance(where, when) {
    System.print("The unicorn prances in %(where) at %(when).")
  }
}

var u = Unicorn.new()
u.prance()                     //> The unicorn prances.
u.prance("Paris")              //> The unicorn prances in Paris.
u.prance("Paris", "midnight")  //> The unicorn prances in Paris at midnight.
```

The number of parameters is part of a method's
[signature](help://wren:guide:method-calls), so one class can define several
`prance` methods. Each is separate; there are no optional parameters.

### Getters

A getter has no parameter list.

```wren
class Unicorn {
  construct new() {}
  isFancy { true }
}
System.print(Unicorn.new().isFancy) //> true
```

### Setters

A setter is a name, `=`, and one parameter in parentheses.

```wren
class Unicorn {
  construct new() {}
  rider { _rider }
  rider=(value) { _rider = value }
}
var u = Unicorn.new()
u.rider = "Ada"
System.print(u.rider) //> Ada
```

### Operators

Prefix operators have no parameter list. Infix operators take one parameter,
the right-hand operand. Subscripts put their parameters in square brackets,
and a subscript setter adds `=(value)`.

```wren
class Vec {
  construct new(x, y) {
    _x = x
    _y = y
  }
  x { _x }
  y { _y }

  - { Vec.new(-_x, -_y) }
  +(other) { Vec.new(_x + other.x, _y + other.y) }
  ==(other) { other is Vec && _x == other.x && _y == other.y }
  !=(other) { !(this == other) }
  [i] { i == 0 ? _x : _y }
  [i]=(value) {
    if (i == 0) _x = value else _y = value
  }
  toString { "(%(_x), %(_y))" }
}

var a = Vec.new(1, 2)
var b = Vec.new(10, 20)
System.print(a + b)               //> (11, 22)
System.print(-a)                  //> (-1, -2)
System.print(a == Vec.new(1, 2))  //> true
System.print(a != Vec.new(1, 2))  //> false
a[1] = 5
System.print(a[1])                //> 5
```

`==` and `!=` are separate methods, and the default `!=` does not call your
`==`, so define both. Overriding `toString` controls how `System.print` and
interpolation show the object. A subscript needs at least one parameter.

## this

Inside a method, `this` is the object the method was called on.

```wren
class Unicorn {
  construct new() {}
  name { "Francis" }
  printName() {
    System.print(this.name) //> Francis
  }
}
Unicorn.new().printName()
```

A function created inside a method keeps that method's `this`, so callbacks
work as you'd expect:

```wren
class Unicorn {
  construct new() {}
  name { "Francis" }
  printNameTwice() {
    (1..2).each { System.print(this.name) }
  }
}
Unicorn.new().printNameTwice()
//> Francis
//> Francis
```

Using `this` outside a method is a compile error.

### Implicit this

You can call a method on yourself without writing `this.`:

```wren
class Unicorn {
  construct new() {}
  name { "Francis" }
  printName() {
    System.print(name) //> Francis
  }
}
Unicorn.new().printName()
```

When a bare name appears in a method, Wren decides what it means like this:

1. A local variable with that name wins.
2. Otherwise, a name starting with a **lowercase** letter is a method call on
   `this`.
3. Otherwise, it is a variable from the surrounding scope, usually a class
   name.

```wren
var shadowed = "surrounding"
var lowercase = "surrounding"
var Capitalized = "surrounding"

class Scope {
  construct new() {}
  shadowed { "object" }
  lowercase { "object" }
  Capitalized { "object" }

  test() {
    var shadowed = "local"
    System.print(shadowed)    //> local
    System.print(lowercase)   //> object
    System.print(Capitalized) //> surrounding
  }
}
Scope.new().test()
```

## Constructors

Wren gives a class no constructor by default. Declare one with `construct`.
Every constructor has a name; `new` is only a convention.

```wren
class Unicorn {
  construct new(name, color) {
    _name = name
    _color = color
  }

  construct brown(name) {
    _name = name
    _color = "brown"
  }

  describe { "%(_name) is %(_color)." }
}

System.print(Unicorn.new("Fred", "palomino").describe) //> Fred is palomino.
System.print(Unicorn.brown("Dave").describe)           //> Dave is brown.
```

Call a constructor on the class. It creates the instance, runs the body with
`this` set to it, and returns it. A constructor must be a named method with a
parameter list (which may be empty); getters, setters and operators can't be
constructors.

A bare `return` inside a constructor is allowed and still returns the new
instance. Returning a value is an error, even `return this`:

```wren error
class Unicorn {
  construct new() {
    return this
  }
}
//! A constructor cannot return a value
```

## Fields

An instance's state lives in fields. A field name starts with an underscore.
You don't declare fields: assigning one creates it, and reading one that was
never assigned gives `null`.

```wren
class Rectangle {
  construct new(width, height) {
    _width = width
    _height = height
  }
  area { _width * _height }
  label { _label }
}

var r = Rectangle.new(3, 4)
System.print(r.area)  //> 12
System.print(r.label) //> null
```

Fields are private. Only methods of the object's own class can read them. A
subclass can't see its superclass's fields, and a method can't reach the
fields of another instance of its class. To share a value, give it a getter
(and a setter if outside code may change it):

```wren
class Rectangle {
  construct new(width) { _width = width }
  width { _width }
  width=(value) { _width = value }
}

var r = Rectangle.new(3)
r.width = 5
System.print(r.width) //> 5
```

## Static methods and fields

A `static` method is called on the class rather than on an instance.

```wren
class Temperature {
  static toFahrenheit(c) { c * 9 / 5 + 32 }
}
System.print(Temperature.toFahrenheit(100)) //> 212
```

A field whose name starts with **two** underscores is a static field. It is
stored once, on the class, and every static and instance method of the class
shares it. Like other fields it starts as `null`.

```wren
class Ticket {
  construct new() {
    __issued = (__issued || 0) + 1
    _number = __issued
  }
  number { _number }
  static issued { __issued }
}

var a = Ticket.new()
var b = Ticket.new()
System.print(b.number)      //> 2
System.print(Ticket.issued) //> 2
```

## Inheritance

A class can inherit from a superclass with `is`. A method not found on the
object's class is looked up on the superclass, then its superclass, and so on.
Every class inherits from [Object](help://wren:core:Object) in the end.

```wren
class Animal {
  speak() { System.print("...") }
  describe() { System.print("I am an animal.") }
}

class Dog is Animal {
  construct new() {}
  speak() { System.print("Woof") }
}

var d = Dog.new()
d.speak()              //> Woof
d.describe()           //> I am an animal.
System.print(d is Dog)    //> true
System.print(d is Animal) //> true
System.print(Dog.supertype) //> Animal
```

Don't inherit from the built-in value classes (`Bool`, `Num`, `String`,
`Range`, `List`): their methods expect their own internal layout.

Static methods and constructors are **not** inherited. Each class decides how
it is constructed.

```wren error
class Unicorn {
  static canFly { false }
}
class Pegasus is Unicorn {}
System.print(Pegasus.canFly)
//! Pegasus metaclass does not implement 'canFly'
```

```wren error
class Unicorn {
  construct new(name) {}
}
class Pegasus is Unicorn {}
Pegasus.new("Fred")
//! Pegasus metaclass does not implement 'new(_)'
```

## super

`super` calls the superclass's version of a method, usually from the method
that overrides it.

```wren
class Base {
  method() {
    System.print("base method")
  }
}

class Derived is Base {
  construct new() {}
  method() {
    super.method()
    System.print("derived method")
  }
}

Derived.new().method()
//> base method
//> derived method
```

Inside a constructor, `super(…)` with no method name runs the superclass
constructor of the same name on the new instance. That is how a subclass
reuses its parent's setup:

```wren
class Unicorn {
  construct new(name) {
    _name = name
  }
  name { _name }
}

class Pegasus is Unicorn {
  construct new(name) {
    super(name)
  }
  fly() { System.print("%(name) takes off.") }
}

Pegasus.new("Fred").fly() //> Fred takes off.
```

## Attributes

Attributes attach metadata to a class or a method. Write them on the lines
before the definition with `#`. They are an experimental Wren feature and have
no built-in meaning in pc.

An attribute can be a bare key, a key with a value, or a group of keys. A
value must be a literal: a name, string, number or boolean.

```wren
#key
#level = 3
#group(multiple, lines = true)
class Example {
  #test(skip = true, iterations = 32)
  doStuff() {}
}
System.print(Example.attributes) //> null
```

Plain `#` attributes are compiled out. Mark one with `#!` to keep it at
runtime; it then appears on the class's `attributes`. `attributes.self` holds
the class's own attributes and `attributes.methods` holds each method's,
keyed by signature. Attributes are stored by group (`null` for ungrouped
keys), each key holding a list of values.

```wren
// A greeter with runtime attributes.
#!version = 2
class Greeter {
  #!command
  hello() {}
}

System.print(Greeter.attributes.self)                   //> {null: {version: [2]}}
System.print(Greeter.attributes.methods["hello()"])     //> {null: {command: [null]}}
```

Only a first line starting `#!/` is a Unix "shebang" line (skipped, like
`#!/usr/bin/env wren`); a runtime attribute on the first line is kept.

```wren
#!version = 3
class Tool {}
System.print(Tool.attributes.self)  //> {null: {version: [3]}}
```
