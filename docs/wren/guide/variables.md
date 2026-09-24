# Variables

A variable is a named slot for a value. Declare one with `var`:

```wren
var animal = "Slow Loris"
System.print(animal) //> Slow Loris
```

A `var` without an initializer holds `null`.

```wren
var nothing
System.print(nothing) //> null
```

## Scope

A variable exists from its declaration to the end of the
[block](help://wren:guide:syntax) that contains it. Using it before that is a
compile error:

```wren error
{
  System.print(a)
  var a = 123
}
//! Variable is used but not defined
```

And so is using it after the block ends:

```wren error
{
  var a = 123
}
System.print(a)
//! Variable is used but not defined
```

Variables at the top level of a script are *module variables*; all others are
*local*. An inner block may declare a variable with the same name as an outer
one. The inner one hides (shadows) the outer one until the block ends.

```wren
var a = "outer"
{
  var a = "inner"
  System.print(a) //> inner
}
System.print(a) //> outer
```

Declaring the same name twice in the same scope is an error.

```wren error
var a = "hi"
var a = "again"
//! Module variable is already defined
```

## Assignment

Once a variable exists, assign to it with `=`. Wren looks outward through the
enclosing scopes to find it; assigning to a name that was never declared is an
error.

```wren
var a = 123
a = 234
System.print(a) //> 234
```

An assignment is an expression, and its value is the assigned value.

```wren
var a = "before"
System.print(a = "after") //> after
```

If the left side is more than a bare name, such as `point.x = 3`, it isn't a
variable assignment. It calls a setter method; see
[Method Calls](help://wren:guide:method-calls).

## Names pc already uses

pc loads a few classes of its [Desktop Library](help://wren) into every
script, so these capitalized names are taken: `JSON`, `Ensure`, `Runtime`,
`Error`, `ArgumentError`, `Host`, and JSON's helpers `JSONParser`,
`JSONScanner`, `JSONStringifier` and `Token`. Declaring one of those again
is a compile error. (Names ending in `_`, such as `Refs_`, are the library's
plumbing.)

```wren error
class JSON {}
//! Module variable is already defined
```

Everything else in the library (`VFS`, `Dialog`, `Time`, `App`…) is
reached with `import`, so its name is only taken in a module that imports
it, and `import … for Time as Clock` gives it another name there.

For a class of your own, pick another name, such as `JsonWriter`.
