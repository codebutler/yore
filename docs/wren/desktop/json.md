# JSON

`JSON` turns JSON text into Wren values and back. Use it for settings files,
data from other programs, or anything you want to save and load with
[Files](help://wren:desktop:Files). It is plain Wren, with no host calls, so it
works the same in Scribe, droplets, and Wrench programs, and never pauses the
script.

```wren
import "system/files" for Files
import "std/json" for JSON

var settings = {"theme": "dark", "size": 14}
Files.writeText("/Home/Documents/settings.json", JSON.stringify(settings))
var loaded = JSON.parse(Files.readText("/Home/Documents/settings.json"))
System.print(loaded["size"] + 1) //> 15
```

JSON values become these Wren values: objects become
[Map](help://wren:core:Map), arrays become [List](help://wren:core:List),
strings become [String](help://wren:core:String), numbers become
[Num](help://wren:core:Num), `true` and `false` become
[Bool](help://wren:core:Bool), and `null` becomes `null`.

A map's keys come back in no particular order, the same as any Wren map (see
[Maps](help://wren:guide:maps)). Read values by key rather than printing the
whole map when order matters.

### JSON.parse(string)

Reads the JSON text in `string` and returns the value it describes.

```wren
import "std/json" for JSON
var data = JSON.parse("{\"name\": \"Ada\", \"langs\": [\"Wren\", \"C\"]}")
System.print(data["name"]) //> Ada
System.print(data["langs"][1]) //> C
```

Text that isn't JSON aborts the fiber with `Invalid JSON:` and where the
problem is. Lines and columns count from 0.

```wren
import "std/json" for JSON
var err = Fiber.new { JSON.parse("{\"a\": }") }.try()
System.print(err) //> Invalid JSON: Unexpected "RIGHT_BRACE" at line 0, column 7
```

It follows the JSON standard (RFC 8259) exactly, accepting and rejecting the
same text JavaScript's `JSON.parse` does. So items need commas between them
and none after the last, nothing may follow the value but whitespace, and
numbers may have an exponent but no leading `+`, leading zero or bare `.`.
Strings take every JSON escape, including `\uXXXX`; a pair of them that
makes up one character above U+FFFF (an emoji, say) becomes that character.
A number too big for a [Num](help://wren:core:Num), like `1e999`, aborts.

```wren
import "std/json" for JSON
System.print(JSON.parse("[1.5e3, -0.25, 0]")) //> [1500, -0.25, 0]
System.print(JSON.parse("\"caf\\u00e9 \\ud83d\\ude00\"")) //> café 😀
System.print(Fiber.new { JSON.parse("[1, 2 3]") }.try()) //> Invalid JSON: Unexpected "NUMBER 3" at line 0, column 7
System.print(Fiber.new { JSON.parse("[1, 2,]") }.try()) //> Invalid JSON: Unexpected "RIGHT_BRACKET" at line 0, column 7
System.print(Fiber.new { JSON.parse("1 2") }.try()) //> Invalid JSON: Unexpected "NUMBER 2" at line 0, column 3
```

### JSON.stringify(object)

Returns `object` written as JSON text, on one line with no spaces. It can
write maps, lists, strings, numbers, booleans and `null`, nested as deep as
you like. Map keys should be strings. Quotes, backslashes, newlines, tabs and
other control characters in strings are escaped.

```wren
import "std/json" for JSON
System.print(JSON.stringify([1, "two", true, null])) //> [1,"two",true,null]
System.print(JSON.stringify("say \"hi\"\n")) //> "say \"hi\"\n"
```

JSON has no `nan` or infinity, so those numbers are written as `null`, as
JavaScript does. Any other kind of value — a
[Range](help://wren:core:Range), a function, an object of your own class —
has no JSON form and comes back as `null`, with no error. Convert such values yourself first, for example a range with
`toList`.

```wren
import "std/json" for JSON
System.print(JSON.stringify([1 / 0, 0 / 0])) //> [null,null]
System.print(JSON.stringify(1..3)) //> null
System.print(JSON.stringify((1..3).toList)) //> [1,2,3]
```

### JSON.tokenize(string)

Splits JSON text into its pieces — brackets, colons, commas, strings,
numbers — and returns them as a [List](help://wren:core:List), ending with
`EOF`. Each piece prints as its kind, followed by its value for strings,
numbers and literals. You won't need this to read JSON; it is useful for
seeing why a piece of text won't parse.

```wren
import "std/json" for JSON
System.print(JSON.tokenize("{\"a\": 1}")) //> [LEFT_BRACE, STRING a, COLON, NUMBER 1, RIGHT_BRACE, EOF]
```

Text with a character JSON doesn't allow aborts the same way `JSON.parse`
does.
