# ArgumentError

An `ArgumentError` says that a function was called with a bad argument. It is
an [Error](help://ref:wren/builtin:Error) with a message you choose.
[Ensure](help://ref:wren/builtin:Ensure)'s checks create one and raise it, which
is where their messages come from. It works everywhere the Desktop Library is
loaded: Scribe, droplets, and Wrench programs.

```wren
class Temperature {
  static fromCelsius(c) {
    if (c < -273.15) ArgumentError.new("Below absolute zero: %(c)").raise()
    return c * 9 / 5 + 32
  }
}
System.print(Temperature.fromCelsius(100)) //> 212
var err = Fiber.new { Temperature.fromCelsius(-300) }.try()
System.print(err) //> Below absolute zero: -300
```

`Ensure.argumentError(msg)` is a shortcut for
`ArgumentError.new(msg).raise()`.

### ArgumentError.new(message)

Creates an error with the [String](help://wren:core:String) `message`.
Creating it doesn't stop anything; call `raise()` (inherited from
[Error](help://ref:wren/builtin:Error)) to abort the fiber with it.

```wren
var e = ArgumentError.new("name can't be empty")
System.print(e is Error) //> true
```

### message

The message the error was created with.

```wren
System.print(ArgumentError.new("too long").message) //> too long
```
