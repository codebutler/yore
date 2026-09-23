# Functions and Closures

A function is a bundle of code you can store in a variable or pass to a
method. Functions are objects, instances of [Fn](help://wren:core:Fn).

Functions are not methods. A method belongs to a class and is called on an
object; a function stands alone and is called with `call`.

## Creating a function

`Fn.new` takes a block and returns it as a function. Run it with `call()`.

```wren
var sayHello = Fn.new { System.print("hello") }
sayHello.call() //> hello
```

## Parameters

List parameters between `|` bars right after the opening brace, and pass the
arguments to `call`.

```wren
var sayMessage = Fn.new {|recipient, message|
  System.print("message for %(recipient): %(message)")
}
sayMessage.call("Bob", "Good day") //> message for Bob: Good day
```

Passing fewer arguments than the function has parameters is an error:

```wren error
var add = Fn.new {|a, b| a + b }
add.call(1)
//! Function expects more arguments
```

Extra arguments are ignored.

```wren
var first = Fn.new {|a| a }
System.print(first.call(1, 2, 3)) //> 1
```

## Returning values

A body with no newline after the `{` (or after the parameter list) is a single
expression, and the function returns its value. A body that starts with a
newline returns `null` unless it uses `return`. These two do the same thing:

```wren
var short = Fn.new { "return value" }
var long = Fn.new {
  return "return value"
}
System.print(short.call()) //> return value
System.print(long.call())  //> return value
```

## Closures

A function can use variables from the scope around it, and it keeps them alive
after that scope ends.

```wren
class Counter {
  static create() {
    var i = 0
    return Fn.new { i = i + 1 }
  }
}

var counter = Counter.create()
System.print(counter.call()) //> 1
System.print(counter.call()) //> 2
System.print(counter.call()) //> 3
```

`create` has returned, but the function still reads and updates its `i`.

A function made inside a method also keeps that method's `this`. See
[Classes](help://wren:guide:classes).

## Block arguments

Functions are often passed to methods. When a function is the last argument,
write just the block after the call, without `Fn.new` and without putting it
in the parentheses. These are the same:

```wren
var list = [1, 2, 3, 4, 5]
System.print(list.where(Fn.new {|value| value > 3 }).toList) //> [4, 5]
System.print(list.where {|value| value > 3 }.toList)         //> [4, 5]
```

Other arguments go in the parentheses as usual:

```wren
var total = [1, 2, 3].reduce(10) {|sum, n| sum + n }
System.print(total) //> 16
```

A block argument is only syntax. Whatever the method receives is an ordinary
function. Here is a class that takes one both ways:

```wren
class Clickable {
  construct new() {
    _button = 0
  }

  onClick(fn) { _fn = fn }

  onClick(button, fn) {
    _button = button
    _fn = fn
  }

  fire(button) {
    if (_fn && button == _button) _fn.call(button)
  }
}

var link = Clickable.new()
link.onClick {|button| System.print("clicked by button %(button)") }
link.fire(0) //> clicked by button 0

var menu = Clickable.new()
var handler = Fn.new {|button| System.print("right-clicked") }
menu.onClick(1, handler)
menu.fire(0)
menu.fire(1) //> right-clicked
```

`Fn.new` itself is a method with a block argument: all it does is return the
function you gave it.

## Callable objects

Anything with a `call` method can stand in for a function, as long as the code
using it only calls `call`.

```wren
class Greeter {
  construct new(greeting) { _greeting = greeting }
  call(name) { System.print("%(_greeting), %(name)") }
}

var callbacks = [Fn.new {|name| System.print("Hi, %(name)") }, Greeter.new("Hello")]
for (cb in callbacks) cb.call("Ada")
//> Hi, Ada
//> Hello, Ada
```
