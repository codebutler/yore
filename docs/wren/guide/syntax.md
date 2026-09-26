# Syntax

Wren looks like a small, tidy C. A script is plain text, run from top to
bottom. In pc you write scripts in Scribe and press **Run**; `System.print`
output appears in Scribe's console.

```wren
System.print("Hello, Yore") //> Hello, Yore
```

## Comments

Line comments start with `//` and run to the end of the line. Block comments
start with `/*` and end with `*/`, and they can span lines.

```wren
// A line comment.
/* A block
   comment. */
System.print("comments are ignored") //> comments are ignored
```

Block comments nest, so you can comment out code that already contains one.

```wren
/* Outer /* inner */ still a comment. */
System.print("done") //> done
```

## Reserved words

These words are part of the language and can't be used as names:

```text
as break class construct continue else false for foreign if import
in is null return static super this true var while
```

## Identifiers

Names start with a letter or underscore and continue with letters, digits and
underscores. Case matters.

```wren
var camelCase = 1
var PascalCase = 2
var ALL_CAPS = 3
var abc123 = 4
System.print(camelCase + PascalCase + ALL_CAPS + abc123) //> 10
```

A leading underscore has a special meaning inside a class: `_name` is a
[field](help://wren:guide:classes). Case matters for another reason too:
inside a method, a lowercase name is looked up as a method on `this`, and a
capitalized one as a variable. See
[Classes](help://wren:guide:classes) for the rule.

## Newlines

Newlines end statements. There are no semicolons.

```wren
System.print("hi")  //> hi
System.print("bye") //> bye
```

A newline after a token that can't end a statement is ignored, so you can wrap
a long line after an open parenthesis, a comma or an operator.

```wren
System.print(
  "wrapped") //> wrapped
var total = 1 +
  2
System.print(total) //> 3
```

## Blocks

Curly braces make a block. Use one anywhere a statement fits, such as the body
of an `if`. Method and function bodies are blocks too.

```wren
var happy = true
if (happy) {
  System.print("clap") //> clap
} else System.print("sad")
```

A block that starts with a newline after the `{` holds statements. As a
method or function body it returns `null` unless you `return` something.

A block with no newline after the `{` holds a single expression and returns
its value. These two functions are the same:

```wren
var short = Fn.new { "single expression" }
var long = Fn.new {
  return "single expression"
}
System.print(short.call()) //> single expression
System.print(long.call())  //> single expression
```

The single-expression form can't hold a statement (`var`, `if`, `for`,
`while`, `return`, `class`, `import`). Put a newline after the `{` when you
need one.

The closing brace makes chains easy to read:

```wren
var numbers = [1, 20, 300]
System.print(numbers.map {|n| n * 2 }.where {|n| n < 100 }.toList) //> [2, 40]
```

## Precedence

From tightest to loosest:

| Level | Operators | Meaning | Associates |
|---|---|---|---|
| 1 | `()` `[]` `.` | Grouping, subscript, method call | Left |
| 2 | `-` `!` `~` | Negate, not, complement | Right |
| 3 | `*` `/` `%` | Multiply, divide, modulo | Left |
| 4 | `+` `-` | Add, subtract | Left |
| 5 | `..` `...` | Inclusive range, exclusive range | Left |
| 6 | `<<` `>>` | Shift left, shift right | Left |
| 7 | `&` | Bitwise and | Left |
| 8 | `^` | Bitwise xor | Left |
| 9 | `\|` | Bitwise or | Left |
| 10 | `<` `<=` `>` `>=` | Comparison | Left |
| 11 | `is` | Type test | Left |
| 12 | `==` `!=` | Equals, not equal | Left |
| 13 | `&&` | Logical and | Left |
| 14 | `\|\|` | Logical or | Left |
| 15 | `?:` | Conditional | Right |
| 16 | `=` | Assignment, setter | Right |

Unlike C, the bitwise operators bind tighter than comparison, so
`a & b == 0` means `(a & b) == 0`.

```wren
System.print(2 + 3 * 4)     //> 14
System.print(6 & 3 == 2)    //> true
System.print(1..3 is Range) //> true
```

Most operators are method calls; see
[Method Calls](help://wren:guide:method-calls).
