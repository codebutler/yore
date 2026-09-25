# Modules and Imports

In Wren, each module has its own top-level scope, and an `import` statement
brings names from another module into yours.

## What pc supports

pc's Wren has no loader for your own files. The only modules you can import
are the two optional ones built into the VM:

- `"random"`, which provides [Random](help://wren:core:Random)
- `"meta"`, which provides [Meta](help://wren:core:Meta)

You don't import the [Desktop Library](help://wren) either. `Files`, `Dialog`,
`Clipboard`, `Time`, `Apps`, `Bus`, `JSON` and the rest are already defined in
every script's main module.

Importing anything else fails when the script runs:

```wren error
import "helpers" for Tools
//! Could not load module 'helpers'
```

To share code between scripts, copy it in. Wrench's code modules are not Wren
modules: a Wrench project compiles as one piece of Wren, so a module's classes
are visible to every form without an import. See Wrench's help.

## Import statements

`import` names a module and, after `for`, the top-level variables to bring
in. Each becomes a new variable in your module with the same name.

```wren
import "random" for Random

var random = Random.new(42)
var roll = random.int(1, 7)
System.print(roll >= 1 && roll <= 6) //> true
```

Import several names by separating them with commas. Use `as` to import a
name under a different one, for example when yours is taken:

```wren
import "random" for Random as Dice

var d = Dice.new(1)
System.print(d.float() < 1) //> true
```

Asking for a name the module doesn't define is an error:

```wren error
import "random" for Shuffle
//! Could not find a variable named 'Shuffle' in module 'random'
```

An import can go anywhere a `var` can, including inside a block. The names it
creates are then local to that block.

```wren
if (true) {
  import "meta" for Meta
  System.print(Meta.compileExpression("1 + 2").call()) //> 3
}
```

## How an import runs

The first import of a module runs its code once; later imports reuse the
result. The imported variable is a copy of the value at the time of the
import, not a live link: reassigning it in either module doesn't affect the
other.

## Module scope

Variables declared at the top level of your script belong to its main module.
Functions and classes in the script can see them. Inside a method, though, a
lowercase name means a method on `this`
(see [Classes](help://wren:guide:classes)), so give a module variable a
capitalized name if methods need it:

```wren
var Greeting = "Hello"

class Greeter {
  static greet(name) { "%(Greeting), %(name)" }
}

System.print(Greeter.greet("Ada")) //> Hello, Ada
```

```wren error
var greeting = "Hello"

class Greeter {
  static greet(name) { "%(greeting), %(name)" }
}

Greeter.greet("Ada")
//! Greeter metaclass does not implement 'greeting'
```

A `return` at the top level stops the module, and so the script. See
[Control Flow](help://wren:guide:control-flow).
