# Ensure

`Ensure` checks the arguments your own functions and classes receive, and
stops the script with a clear message when one is wrong. The Desktop Library
uses it on every call — that is where messages like
`Expected 'String' argument for 'path'` come from. It is plain Wren and works
everywhere the Desktop Library is loaded: Scribe, droplets, and Wrench
programs.

```wren
class Greeter {
  static greet(name, times) {
    Ensure.string(name, "name")
    Ensure.positiveInt(times, "times")
    for (i in 1..times) System.print("Hello, %(name)!")
  }
}
Greeter.greet("Ada", 2)
//> Hello, Ada!
//> Hello, Ada!
```

Every check returns `null` when the value is fine. When it isn't, it aborts
the current fiber with an [ArgumentError](help://ref:wren/builtin:ArgumentError)
message. The `name` you pass is only used in that message, so use the
parameter's name. Catch the abort with a fiber like any other error (see
[Errors](help://wren:guide:errors)):

```wren
var err = Fiber.new { Ensure.num("12", "count") }.try()
System.print(err) //> Expected 'Num' argument for 'count'
```

### Ensure.argumentError(msg)

Aborts the fiber with `msg` as the message. Use it for checks the other
methods don't cover.

```wren
var err = Fiber.new {
  var mode = "sideways"
  if (!["read", "write"].contains(mode)) Ensure.argumentError("Unknown mode '%(mode)'")
}.try()
System.print(err) //> Unknown mode 'sideways'
```

### Ensure.map(v, name)

Aborts unless `v` is a [Map](help://wren:core:Map). The message is
`Expected 'Map' argument for '<name>'`.

```wren
Ensure.map({"a": 1}, "options")
var err = Fiber.new { Ensure.map([1], "options") }.try()
System.print(err) //> Expected 'Map' argument for 'options'
```

### Ensure.list(v, name)

Aborts unless `v` is a [List](help://wren:core:List). The message is
`Expected 'List' argument for '<name>'`.

```wren
var err = Fiber.new { Ensure.list("abc", "items") }.try()
System.print(err) //> Expected 'List' argument for 'items'
```

### Ensure.num(v, name)

Aborts unless `v` is a [Num](help://wren:core:Num). A string that looks like
a number is still a string; convert it with `Num.fromString` first. The
message is `Expected 'Num' argument for '<name>'`.

```wren
Ensure.num(Num.fromString("12"), "count")
System.print("ok") //> ok
```

### Ensure.string(v, name)

Aborts unless `v` is a [String](help://wren:core:String). The message is
`Expected 'String' argument for '<name>'`.

```wren
var err = Fiber.new { Ensure.string(42, "title") }.try()
System.print(err) //> Expected 'String' argument for 'title'
```

### Ensure.bool(v, name)

Aborts unless `v` is `true` or `false`. Other values don't count, even ones
that act like true or false in an `if` (`null`, `0`, `""`). The message is
`Expected 'Bool' argument for '<name>'`.

```wren
var err = Fiber.new { Ensure.bool(null, "enabled") }.try()
System.print(err) //> Expected 'Bool' argument for 'enabled'
```

### Ensure.int(v, name)

Aborts unless `v` is a whole [Num](help://wren:core:Num); negative whole
numbers pass. The message is
`Expected integer (Num) argument for '<name>'`.

```wren
Ensure.int(-3, "offset")
var err = Fiber.new { Ensure.int(1.5, "offset") }.try()
System.print(err) //> Expected integer (Num) argument for 'offset'
```

### Ensure.positiveNum(v, name)

Aborts unless `v` is a [Num](help://wren:core:Num) greater than zero. Zero
and `nan` don't pass. The message is
`Expected positive 'Num' argument for '<name>'`.

```wren
Ensure.positiveNum(0.5, "delay")
var err = Fiber.new { Ensure.positiveNum(0, "delay") }.try()
System.print(err) //> Expected positive 'Num' argument for 'delay'
```

For "zero or more", check it yourself:

```wren
var delay = 0
if (!(delay is Num) || delay < 0) Ensure.argumentError("delay can't be negative")
```

### Ensure.positiveInt(v, name)

Aborts unless `v` is a whole [Num](help://wren:core:Num) greater than zero:
`1`, `2`, `3` and so on. Zero doesn't pass. The message is
`Expected positive integer (Num) argument for '<name>'`.

```wren
Ensure.positiveInt(3, "count")
var err = Fiber.new { Ensure.positiveInt(2.5, "count") }.try()
System.print(err) //> Expected positive integer (Num) argument for 'count'
System.print(Fiber.new { Ensure.positiveInt(0, "count") }.try()) //> Expected positive integer (Num) argument for 'count'
```

### Ensure.fn(v, arity, name)

Aborts unless `v` is a function ([Fn](help://wren:core:Fn)) that takes
exactly `arity` parameters. Use it before storing a callback, so a mistake
shows up where the callback is passed in, not later when it is called. The
message is `Expected 'Fn' with <arity> parameters argument for '<name>'`.

```wren
Ensure.fn(Fn.new {|a, b| a + b }, 2, "combine")
var err = Fiber.new { Ensure.fn(Fn.new {|a| a }, 2, "combine") }.try()
System.print(err) //> Expected 'Fn' with 2 parameters argument for 'combine'
```

### Ensure.type(v, type, name)

Aborts unless `v is type` is true. `type` is a class, including one of your
own; subclasses pass. The other checks are shortcuts for this one. The
message is `Expected '<type>' argument for '<name>'`.

```wren
class Point {
  construct new(x, y) {}
}
Ensure.type(Point.new(1, 2), Point, "origin")
var err = Fiber.new { Ensure.type([1, 2], Point, "origin") }.try()
System.print(err) //> Expected 'Point' argument for 'origin'
```
