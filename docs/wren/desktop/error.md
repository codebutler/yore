# Error

`Error` is the base class for the Desktop Library's error objects. An error
object carries a message and can stop the current fiber with it. The one
error class that ships is [ArgumentError](help://wren:desktop:ArgumentError),
which [Ensure](help://wren:desktop:Ensure) uses. It works everywhere the
Desktop Library is loaded: Scribe, droplets, and Wrench programs.

Wren itself reports errors as strings: `Fiber.abort` stops a fiber with a
message, and `Fiber.try` returns that message (see
[Errors](help://wren:guide:errors) and [Fiber](help://wren:core:Fiber)). An
`Error` is a tidy way to build those messages. Its `raise()` aborts with the
message string, not the object, so the code that catches it gets text it can
print.

`Error` has no constructor of its own, so you don't create one directly.
Subclass it, and give the subclass a constructor and a `message` getter:

```wren
class NotFound is Error {
  construct new(path) { _path = path }
  message { "Nothing at %(_path)" }
}

var err = Fiber.new { NotFound.new("/Home/Missing").raise() }.try()
System.print(err) //> Nothing at /Home/Missing
```

A subclass must define `message`; `toString` and `raise()` both read it.

### toString

Returns the error's `message`, so printing an error object, or putting it
in a string with `%()`, shows its message.

```wren
var e = ArgumentError.new("width must be positive")
System.print("Problem: %(e)") //> Problem: width must be positive
```

### raise()

Aborts the current fiber with the error's `message`. The fiber stops at this
line; if nothing catches it, the script stops and the message is reported
as a runtime error. `Fiber.try` returns the message as a
[String](help://wren:core:String).

```wren
var err = Fiber.new {
  ArgumentError.new("no such color").raise()
  System.print("not reached")
}.try()
System.print(err) //> no such color
```
