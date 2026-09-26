# Error

`Error` is the Desktop Library's error object. An error carries a message and
can stop the current fiber with it. Use it on its own, or as the base class
of your own kinds of error. The one subclass that ships is
[ArgumentError](help://ref:wren/builtin:ArgumentError), which
[Ensure](help://ref:wren/builtin:Ensure) uses. It works everywhere the
Desktop Library is loaded: Scribe, droplets, and Wrench programs.

Wren itself reports errors as strings: `Fiber.abort` stops a fiber with a
message, and `Fiber.try` returns that message (see
[Errors](help://wren:guide:errors) and [Fiber](help://wren:core:Fiber)). An
`Error` is a tidy way to build those messages. Its `raise()` aborts with the
message string, not the object, so the code that catches it gets text it can
print.

```wren
var err = Fiber.new { Error.new("disk is full").raise() }.try()
System.print(err) //> disk is full
```

A subclass lets a caller tell your errors apart, or build the message for
you. Its constructor either passes a message to `super`, or the subclass
defines a `message` getter of its own:

```wren
class NotFound is Error {
  construct new(path) {
    super("Nothing at %(path)")
    _path = path
  }
  path { _path }
}

var e = NotFound.new("/Home/Missing")
System.print(e.path) //> /Home/Missing
var err = Fiber.new { e.raise() }.try()
System.print(err) //> Nothing at /Home/Missing
```

### Error.new(message)

Creates an error with `message`, usually a
[String](help://wren:core:String). Creating it doesn't stop anything; call
`raise()` to abort the fiber with it.

```wren
var e = Error.new("not ready")
System.print(e is Error) //> true
```

### message

The message the error was created with. A subclass may override it to build
the message when it is asked for.

```wren
System.print(Error.new("not ready").message) //> not ready
```

### toString

Returns the error's `message` as a string, so printing an error object, or
putting it in a string with `%()`, shows its message. An error with no
message shows its class name.

```wren
var e = ArgumentError.new("width must be positive")
System.print("Problem: %(e)") //> Problem: width must be positive
```

### raise()

Aborts the current fiber with the error's message, as `toString` gives it (so
an error with no message still aborts, with its class name). The fiber stops
at this line; if nothing catches it, the script stops and the message is reported
as a runtime error. `Fiber.try` returns the message as a
[String](help://wren:core:String).

```wren
var err = Fiber.new {
  ArgumentError.new("no such color").raise()
  System.print("not reached")
}.try()
System.print(err) //> no such color
```
