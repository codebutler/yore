# Strings

A string is an immutable run of bytes, normally UTF-8 text. Its class is
[String](help://wren:core:String).

## Literals

Put text in double quotes. A string may span lines; each line break becomes
`\n`.

```wren
System.print("hi there") //> hi there
System.print("two
lines")
//> two
//> lines
```

Join strings with `+` and repeat one with `*`. Only a string can be added to a
string, so convert other values with `toString` or use interpolation.

```wren
System.print("abc" + "def")     //> abcdef
System.print("ab" * 3)          //> ababab
System.print("n = " + 42.toString) //> n = 42
```

## Escapes

A backslash starts an escape:

| Escape | Meaning |
|---|---|
| `\"` | Double quote |
| `\\` | Backslash |
| `\%` | Percent sign (stops interpolation) |
| `\n` `\r` `\t` | Newline, carriage return, tab |
| `\0` `\a` `\b` `\e` `\f` `\v` | NUL, bell, backspace, escape, form feed, vertical tab |
| `\xhh` | One raw byte, two hex digits |
| `\uhhhh` | A Unicode code point, four hex digits |
| `\Uhhhhhhhh` | A Unicode code point, eight hex digits |

```wren
System.print("say \"hi\"")            //> say "hi"
System.print("C:\\Home")              //> C:\Home
System.print("100\%")                 //> 100%
System.print("\x48\x69\x2e")          //> Hi.
System.print("\u0041\u00DE")          //> AÞ
System.print("\U0001F680".codePoints.toList) //> [128640]
```

## Interpolation

`%(` starts an interpolation. The expression inside the parentheses runs, its
`toString` is called, and the result is spliced in.

```wren
System.print("Math %(3 + 4 * 5) is fun") //> Math 23 is fun
```

Any expression works, including method calls with blocks:

```wren
System.print("squares: %((1..3).map {|n| n * n }.join(" "))") //> squares: 1 4 9
```

## Raw strings

Triple quotes make a raw string. Escapes and interpolation are not processed,
so it can hold quotes, backslashes and other formats as-is.

```wren
System.print("""C:\Home "quoted" %(not code)""") //> C:\Home "quoted" %(not code)
```

When the opening and closing `"""` sit on lines of their own, those two lines
are dropped. Indentation on the lines in between is kept.

```wren
var json = """
  {"name": "Wren"}
"""
System.print(json) //>   {"name": "Wren"}
```

## Bytes and code points

A string is a sequence of bytes, but most methods think in *code points*
(roughly, characters). One code point takes one to four bytes in UTF-8.
`count` counts code points; `bytes.count` counts bytes.

```wren
var word = "Fäcëhämmër"
System.print(word.count)       //> 10
System.print(word.bytes.count) //> 14
```

Indexes are **byte offsets**. `word[i]` returns the code point that starts at
byte `i`. That sounds awkward, but search methods return byte offsets too, so
the two fit together:

```wren
var word = "Fäcëhämmër"
var h = word.indexOf("h")
System.print(h)       //> 6
System.print(word[h]) //> h
```

A range subscript returns a substring. Negative indexes count from the end.

```wren
var s = "hello wren"
System.print(s[0...5])  //> hello
System.print(s[-4..-1]) //> wren
```

`codePoints` gives the numeric code points and `bytes` gives the raw bytes.
Iterating a string with `for` walks its code points as one-character strings.

```wren
System.print("hello".bytes[1])         //> 101
System.print("(ᵔᴥᵔ)".codePoints[4])     //> 7461
System.print(String.fromCodePoint(65)) //> A
var chars = []
for (c in "(ᵔᴥᵔ)") chars.add(c)
System.print(chars)                    //> [(, ᵔ, ᴥ, ᵔ, )]
```

## Common methods

```wren
var s = "  Hello, Wren  "
System.print(s.trim())                          //> Hello, Wren
System.print("hello".startsWith("he"))           //> true
System.print("hello".endsWith("lo"))             //> true
System.print("hello".contains("ell"))            //> true
System.print("abcabc".indexOf("c"))              //> 2
System.print("abcabc".indexOf("c", 3))           //> 5
System.print("a b c".replace(" ", "-"))          //> a-b-c
System.print("a,b,c".split(","))                 //> [a, b, c]
System.print(["x", "y"].join(" + "))             //> x + y
System.print("xxhixx".trim("x"))                 //> hi
```

Strings have `==` and `!=` but no `<` or `>`. A string is also a
[Sequence](help://wren:core:Sequence), so `map`, `where`, `toList` and friends
work on its characters.

```wren
System.print("abc".map {|c| c + c }.join()) //> aabbcc
```

The [String](help://wren:core:String) reference lists every method.
