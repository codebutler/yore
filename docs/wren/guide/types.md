# Types

Wren checks nothing about types: any variable can hold any value, and a
method finds out what it was given when it calls something on it. pc's Wren
lets you write down what a name is meant to hold, after the word `as`. The
VM throws the annotation away, so a program runs exactly the same with or
without it. The editors read it: Scribe, Wrench and Slide's script editor
use it to complete members, explain names when you hover over them, and mark
mistakes before you run.

```wren
class Contact {
  construct new(name as String, age as Num) {
    _name = name
    _age = age
  }
  name as String { _name }
  isAdult as Bool { _age >= 18 }
  greet(other as Contact) as String { "Hello %(other.name), I'm %(_name)" }
}

var ada as Contact = Contact.new("Ada", 36)
var grace = Contact.new("Grace", 12)
System.print(ada.greet(grace)) //> Hello Grace, I'm Ada
System.print(grace.isAdult)    //> false
```

## Where an annotation goes

After any name that is being declared:

- a parameter: `greet(other as Contact)`, a setter's `name=(value as String)`
- a method's result, after its signature: `greet(other) as String`, a
  getter's `name as String { _name }`
- a variable: `var count as Num = 0`
- a loop variable: `for (c as Contact in contacts)`
- a block parameter: `{|c as Contact| c.name }`
- a field, on a line of its own in the class body: `_items as List(of String)`

```wren
class Shelf {
  _books as List(of String)

  construct new() { _books = [] }
  add(title as String) { _books.add(title) }
  titles as List(of String) { _books }
}

var shelf = Shelf.new()
shelf.add("Dune")
shelf.add("Emma")
for (title as String in shelf.titles) System.print(title)
//> Dune
//> Emma
System.print(shelf.titles.map {|t as String| t.count }.toList) //> [4, 4]
```

## Writing a type

A type is a class name, and these combinations of one:

| You write | It means |
|---|---|
| `Contact or Null` | either one; a value that may be missing says so with `or Null` |
| `List(of String)`, `Map(of String, Num)` | a list of strings, a map from strings to numbers |
| `Fn(Contact) as Bool` | a block that takes a Contact and returns a Bool |
| `"left" or "right"` | exactly one of those strings |
| `1 or 2 or 3` | exactly one of those numbers |
| `Any` | anything: says nothing, on purpose |

pc adds four names for kinds of value the VM doesn't tell apart: `Int` (a
whole Num), `FilePath` (a String that names a file), `Printable` (any value
whose text is used) and `Bytes` (a String holding raw bytes).

```wren
class Heading {
  static size(level as 1 or 2 or 3) as Num { [24, 18, 14][level - 1] }
  static align(side as "left" or "right" or "center") as String { side }
}
System.print(Heading.size(2))       //> 18
System.print(Heading.align("left")) //> left
```

## Generic classes and methods

A class can take type parameters, written after its name with `of`. The
same goes for a method: `map(of U)` says the method has a type `U` of its
own. A bound, `as Widget`, says what a parameter must at least be.

```wren
class Stack(of T) {
  construct new() { _items = [] }
  push(item as T) { _items.add(item) }
  pop() as T or Null { _items.count == 0 ? null : _items.removeAt(-1) }
  map(of U)(transform as Fn(T) as U) as List(of U) { _items.map(transform).toList }
}

var stack = Stack.new()
stack.push(3)
stack.push(4)
System.print(stack.map {|n| n * 10 }) //> [30, 40]
System.print(stack.pop())            //> 4
```

The editor works out a generic's arguments from what you give it:
`Stack.new()` then `push(3)` is still a bare `Stack`, but `[1, 2]` is a
`List(of Num)` and `xs.map {|x| x.name }` is a `Sequence(of String)` when
`x.name` is a String.

## Records

A Map often has a fixed set of string keys: what `JSON.parse` returns, an
option map, a contact card. A `record` gives that shape a name. It is not a
class (nothing is created, and a record's value is still a Map), but the
editor checks its keys: `c["nmae"]` is marked as a misspelling of `"name"`,
and a map literal given where a record is expected is checked for missing
and unknown keys.

```wren
record Contact { name as String, phone as String or Null }

var ada as Contact = {"name": "Ada", "phone": null}
System.print(ada["name"]) //> Ada
```

A field whose type may be `Null` may also be left out. The desktop's own
option maps have names too, written with no import: `Dialog.show(text,
opts)` takes a `MessageBoxOptions`, and hovering over the name shows its
keys.

## What the editor works out

The editor only gives a name a type when it is certain. The annotation is
the most certain thing there is. Without one, the editor still knows a
literal (`"Ada"` is a String, `[1, 2]` a List of Num), what a constructor
makes, what a method's declaration says it returns, and a `var` that is
never assigned again. It never guesses from how a value is used or what a
run once saw. A name it can't be sure of is untyped, and it says so rather
than guessing.

It also follows the checks the code makes. After `if (c == null) return`,
`c` is no longer `Contact or Null` but a `Contact`. Inside
`if (w is Button)`, `w` is a `Button`.

```wren
class Book {
  static find(title as String) as String or Null { title == "Dune" ? "Herbert" : null }
}
var author = Book.find("Dune")
if (author == null) Fiber.abort("not found")
System.print(author.count) //> 7
```

A method that overrides one in its superclass takes that method's types
without repeating them. A droplet's `class Main is Droplet` gets its
`onOpen(path)` typed this way: `path` is a `FilePath`.

## How strict

Every Wren editor has **Code ▸ Type Checking**:

- **Standard** (the default) marks a value given where its type doesn't fit
  as a warning, and a member called on something that may be `null` as a
  note.
- **Strict** makes those errors and warnings, and also marks what has no
  type at all: a method's parameter, a field, a public method's result.
- **Off** marks nothing about types; completion and hover still use them.

## At run time

Annotations don't change what a program does, with one exception you turn
on yourself. In Wrench, **Project Properties ▸ Check types while running in
Wrench** makes a debug run test each annotated parameter as its method is
called, and each annotated result as it returns. A value that doesn't fit
stops the program at that call: `TypeError: expected String for 'who', got
Num`. Only classes are tested (a `List(of String)` is checked to be a
List), and an app made with Make App never checks.
