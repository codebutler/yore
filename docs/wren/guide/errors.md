# Error Handling

Wren has three kinds of error: compile errors, runtime errors, and failures a
method reports by returning a value.

In pc, Scribe shows compile and runtime errors in its console with the line
they happened on, and marks the line in the editor.

## Compile errors

Wren compiles the whole script before running any of it. Code that breaks the
grammar is caught then:

```wren error
System.print(1 + * 2)
//! Expected expression
```

So are some mistakes about names, such as declaring a variable twice in one
scope or using one that doesn't exist:

```wren error
var a = "once"
var a = "twice"
//! Module variable is already defined
```

Because nothing runs until the whole script compiles, a script with a compile
error does nothing at all.

## Runtime errors

Other mistakes only show up while the code runs. The most common is calling a
method the object doesn't have:

```wren error
class Foo {
  construct new() {}
}
Foo.new().someRandomMethod
//! Foo does not implement 'someRandomMethod'
```

Another is passing the wrong kind of argument:

```wren error
var list = ["a", "b", "c"]
list["1"]
//! Subscript must be a number or a range
```

Others include an index out of bounds or a function called with too few
arguments. A runtime error stops the script and prints the message with a
stack trace showing where it happened and the calls that led there.

## Catching runtime errors

Wren has no `try`/`catch` statement. Errors belong to fibers instead: a runtime
error aborts the fiber it happens in. Normally that also aborts every fiber
that called it, up to the main fiber, and the script stops.

To catch one, run the risky code in a fiber with `try()` instead of `call()`.
If the fiber aborts, `try()` returns the error message; the error goes no
further.

```wren
var fiber = Fiber.new {
  123.badMethod
}

var error = fiber.try()
System.print("Caught: " + error) //> Caught: Num does not implement 'badMethod'.
System.print(fiber.error)        //> Num does not implement 'badMethod'.
System.print("still running")    //> still running
```

After an error, `fiber.error` holds the message and the fiber can't be run
again. `try()` also catches errors raised in fibers that the tried fiber
calls.

If the fiber finishes normally, `try()` returns its result and `error` is
`null`:

```wren
var fiber = Fiber.new { 6 * 7 }
System.print(fiber.try())  //> 42
System.print(fiber.error)  //> null
```

## Desktop errors

The [Desktop Library](help://wren) reports problems the same way. Reading a
file that isn't there, writing outside `/Home`, or passing an argument of the
wrong type aborts the fiber. Wrap the call in a fiber to handle it:

```wren
import "system/files" for Files

var result = Fiber.new { Files.readText("/Home/Documents/missing.txt") }.try()
System.print(result.contains("ENOENT")) //> true
```

```wren
import "system/files" for Files

var fiber = Fiber.new { Files.readText(42) }
fiber.try()
System.print(fiber.error) //> Expected 'String' argument for 'path'
```

Argument checks come from [Ensure](help://ref:wren/builtin:Ensure), which you can
use in your own code too.

## Raising your own errors

`Fiber.abort(message)` aborts the current fiber with your message, like a
built-in runtime error.

```wren
var withdraw = Fn.new {|balance, amount|
  if (amount > balance) Fiber.abort("Insufficient funds")
  return balance - amount
}

var fiber = Fiber.new { withdraw.call(10, 50) }
System.print(fiber.try()) //> Insufficient funds
```

Pass a string. `Fiber.abort(null)` does nothing.

## Failures

Some operations can fail for reasons that aren't bugs, such as parsing a
number from text the user typed. These don't abort. They return a value that
means "it didn't work", usually `null`:

```wren
var input = "twelve"
var n = Num.fromString(input)
if (n == null) {
  System.print("Not a number: %(input)") //> Not a number: twelve
}
```

Check for that value where the failure is expected, and keep fibers and
`try()` for real errors.
