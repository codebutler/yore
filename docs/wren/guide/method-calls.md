# Method Calls

Most Wren code is method calls. A call has a *receiver*, a `.`, a name and an
argument list:

```wren
System.print("Heyoo") //> Heyoo
```

Separate arguments with commas. The list may be empty.

```wren
var list = ["a", "c"]
list.insert(1, "b")
System.print(list) //> [a, b, c]
list.clear()
System.print(list) //> []
```

Wren evaluates the receiver and the arguments left to right, looks the method
up on the receiver's [class](help://wren:guide:classes), and runs it.

## Signatures

A method is identified by its *signature*: its name plus how many arguments it
takes. A class can have several methods with the same name as long as they
take different numbers of arguments. [Random](help://wren:core:Random) has
`int(_)` and `int(_, _)`:

```wren
import "random" for Random
var random = Random.new(1)
var a = random.int(4)     // 0 up to (not including) 4
var b = random.int(3, 10) // 3 up to (not including) 10
System.print(a >= 0 && a < 4)  //> true
System.print(b >= 3 && b < 10) //> true
```

These are two separate methods, not one method with an optional argument.
Calling a signature the class doesn't have is a runtime error:

```wren error
var list = [1, 2, 3]
list.insert(0)
//! List does not implement 'insert(_)'
```

## Getters

A getter has no parentheses. It reads a property of the object.

```wren
System.print("string".count)  //> 6
System.print((1..10).min)     //> 1
System.print([1, 2].isEmpty)  //> false
```

The parentheses are part of the signature, so `count` and `count()` are
different methods. Call a getter as a getter:

```wren error
System.print("string".count())
//! String does not implement 'count()'
```

When you design a class: make a member a `()` method if it changes something
or has other versions that take arguments (`Fiber.yield()` and
`Fiber.yield(value)`); otherwise it can be a getter.

## Setters

A setter looks like an assignment to a property:

```wren
class Person {
  construct new() { _height = 70 }
  height { _height }
  height=(value) { _height = value }
}
var person = Person.new()
person.height = 74
System.print(person.height) //> 74
```

`person.height = 74` calls the method `height=(_)` with `74`. A class can have
a getter and a setter with the same name. See
[Classes](help://wren:guide:classes) for how to define them.

## Operators

Operators are method calls too. The prefix operators are `!`, `~` and `-`.
`!ready` calls the `!` method on `ready`.

The infix operators are:

```text
* / % + - .. ... << >> < <= > >= == != & ^ | is
```

`a + b` calls the `+(_)` method on `a`, passing `b`. `-` exists as both a
prefix (`-`) and infix (`-(_)`) method; the signatures differ, so there is no
clash.

```wren
System.print(3 + 4)       //> 7
System.print(-(3))        //> -3
System.print(5 > 2)       //> true
System.print(6 & 3)       //> 2
System.print(3 is Num)    //> true
System.print("a" is Num)  //> false
```

`..` and `...` build [ranges](help://wren:guide:values). `is` tests whether an
object is an instance of a class or one of its subclasses.

`&&`, `||` and `?:` are not method calls: they skip evaluating an operand.
See [Control Flow](help://wren:guide:control-flow).

## Subscripts

Square brackets call the subscript method `[_]`:

```wren
var list = ["a", "b"]
var map = {"key": "value"}
System.print(list[0])     //> a
System.print(map["key"])  //> value
```

A subscript can take more than one argument (`[_, _]`), which suits grids and
matrices. Subscript setters have the signature `[_]=(_)`:

```wren
var list = ["a", "b"]
list[0] = "item"
System.print(list) //> [item, b]
```
