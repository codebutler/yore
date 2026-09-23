# Meta

Static methods for running Wren source code that your script builds at run
time, and for listing a module's top-level variables.

`Meta` lives in the optional `meta` module, so import it first:

```wren
import "meta" for Meta

var a = 2
var b = 3
Meta.eval("System.print(a * b)")  //> 6
```

`meta` and `random` ([Random](help://wren:core:Random)) are the only modules
a script can import in pc; everything else — the core classes and the
desktop library — is available without an import. See
[modules](help://wren:guide:modules).

Code compiled by `Meta` runs in your script's module: it can read and assign
your top-level variables and define new ones. But your script is compiled
before it runs, so the script's own code can't name a variable that only an
`eval` defines — reach it through more `Meta` code instead.

### Meta.getModuleVariables(module)

Returns a list of the names of every top-level variable in the module named
`module` — the ones it declares (including classes, and ones declared
further down the file) plus everything it can see from the core module and
its imports. Local variables inside functions and methods are not included.

Your script's module is named `"main"`. In pc the list also includes the
desktop library's classes, so expect it to be long.

```wren
import "meta" for Meta

var answer = 42
class Recipe {}

var names = Meta.getModuleVariables("main")
System.print(names.contains("answer"))   //> true
System.print(names.contains("Recipe"))  //> true
System.print(names.contains("List"))     //> true
```

Aborts the fiber if `module` is not a string or no module has that name.

### Meta.eval(source)

Compiles `source` as Wren statements and runs them at once, in your script's
module.

```wren
import "meta" for Meta

var total = 0
Meta.eval("for (i in 1..4) total = total + i")
System.print(total)  //> 10
```

Aborts the fiber if `source` is not a string. If it does not compile, aborts
with the message `Could not compile source code.` — the compiler's own
messages are not shown.

```wren error
import "meta" for Meta

Meta.eval("var = 1") //! Could not compile source code.
```

### Meta.compileExpression(source)

Compiles `source` as a single expression and returns a function that
evaluates it — without calling it. Call it (with no arguments) as often as
you like; it sees your top-level variables as they are at the time.

```wren
import "meta" for Meta

var d = 4
var e = 5
var product = Meta.compileExpression("d * e")
System.print(product.call())  //> 20
d = 10
System.print(product.call())  //> 50
```

If `source` does not compile, returns `null` and reports the compiler's
messages as errors in the console. Aborts the fiber if `source` is not a
string.

### Meta.compile(source)

Compiles `source` as Wren statements and returns a function that runs them —
without calling it. Use `return` in the source to give the function a
result.

```wren
import "meta" for Meta

var squarer = Meta.compile("return 7 * 7")
System.print(squarer.call())  //> 49
```

The source can declare classes, which lets a script generate code. Here
each call builds a small enum class and returns it:

```wren
import "meta" for Meta

class Enum {
  static create(name, members) {
    var s = "class %(name) {\n"
    for (i in 0...members.count) {
      s = s + "  static %(members[i]) { %(i) }\n"
    }
    s = s + "}\nreturn %(name)"
    return Meta.compile(s).call()
  }
}

var Fruits = Enum.create("Fruits_", ["orange", "apple", "banana"])
System.print(Fruits.banana)  //> 2
System.print(Fruits.apple)   //> 1
```

If `source` does not compile, returns `null` and reports the compiler's
messages as errors in the console. Aborts the fiber if `source` is not a
string.

```wren error
import "meta" for Meta

System.print(Meta.compile("var = 1"))  //! Expect variable name.
```
