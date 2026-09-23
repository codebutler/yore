# String

A string is an immutable sequence of bytes. It usually holds text, in which
case the bytes are the UTF-8 encoding of the text's code points (roughly, its
characters) — but it can hold any bytes, including zero bytes and invalid
UTF-8. See [strings](help://wren:guide:strings) for literals, escapes and
`%(...)` interpolation.

A string is a [Sequence](help://wren:core:Sequence) of its code points, so
all of Sequence's methods work on it — `count`, `map`, `where`, `toList`,
`join` and the rest. Iterating a string gives each code point as a
one-character string:

```wren
for (c in "héllo") System.write(c + " ")
System.print()                                 //> h é l l o
System.print("héllo".count)                    //> 5
System.print("abc".map {|c| c + c }.join("-")) //> aa-bb-cc
```

Strings compare by value with `==` and `!=` (inherited from
[Object](help://wren:core:Object)): two strings are equal when they hold the
same bytes.

**Indexes are byte offsets.** A code point can take one to four bytes, so
there is no fast way to jump to "the fifth character". Instead, `[index]`,
`indexOf` and the other index-based methods count *bytes*. Since the methods
that find things also return byte offsets, the two fit together:

```wren
var metalBand = "Fäcëhämmër"
var h = metalBand.indexOf("h")
System.print(h)             //> 6
System.print(metalBand[h])  //> h
```

A string can also be indexed with a [Range](help://wren:core:Range) of byte
offsets to take a substring:

```wren
var example = "hello wren"
System.print(example[0...5])   //> hello
System.print(example[-4..-1])  //> wren
```

To work with a string as numeric code points, use `codePoints`; to see its
raw bytes, use `bytes`.

### String.fromCodePoint(codePoint)

Creates a string containing the UTF-8 encoding of the code point
`codePoint`.

```wren
System.print(String.fromCodePoint(8225))  //> ‡
System.print(String.fromCodePoint(65))    //> A
```

Aborts the fiber if `codePoint` is not an integer from `0` to `0x10ffff`.

### String.fromByte(byte)

Creates a one-byte string containing the byte `byte`. A byte above `0x7f` on
its own is not valid UTF-8, but the string holds it anyway.

```wren
System.print(String.fromByte(65))                  //> A
System.print(String.fromByte(255).bytes.toList)    //> [255]
```

Aborts the fiber if `byte` is not an integer from `0` to `0xff`.

### +(other)

Returns a new string with `other` appended to this one. Aborts the fiber if
`other` is not a string — to join in a number or another value, use
interpolation or `toString`.

```wren
var n = 3
System.print("n = " + n.toString)  //> n = 3
System.print("n = %(n)")           //> n = 3
```

### [index]

Returns a string containing the code point that starts at byte `index`. A
negative index counts back from the end of the string.

```wren
System.print("hello"[1])    //> e
System.print("hello"[-1])   //> o
System.print("ʕ•ᴥ•ʔ"[5])    //> ᴥ
```

In the bear, `ʕ` is two bytes and `•` is three, so byte 5 is where `ᴥ`
starts. If `index` points into the middle of a code point, or at invalid
UTF-8, the result is a one-byte string holding just that byte:

```wren
System.print("I ♥ NY"[3].bytes.toList)  //> [153]
```

If `index` is a [Range](help://wren:core:Range), returns the substring
covering those bytes.

```wren
System.print("hello"[1..3])   //> ell
System.print("hello"[1...3])  //> el
```

Aborts the fiber if `index` is not an integer or a range, or is out of
bounds.

### contains(other)

Returns `true` if `other` appears anywhere in the string. Aborts the fiber
if `other` is not a string.

```wren
System.print("hello".contains("ell"))  //> true
```

### endsWith(suffix)

Returns `true` if the string ends with `suffix`. Aborts the fiber if
`suffix` is not a string.

### indexOf(search)

Returns the byte offset of the first occurrence of `search` in the string,
or `-1` if it does not occur. Aborts the fiber if `search` is not a string.

```wren
System.print("hello".indexOf("l"))  //> 2
System.print("hello".indexOf("z"))  //> -1
```

### indexOf(search, start)

Like `indexOf(search)`, but starts looking at byte offset `start` and
searches forward to the end. A negative `start` counts back from the end of
the string.

```wren
System.print("hello".indexOf("l", 3))   //> 3
System.print("hello".indexOf("l", -2))  //> 3
```

Aborts the fiber if `search` is not a string, or `start` is not an integer
within the string's length in bytes.

### startsWith(prefix)

Returns `true` if the string starts with `prefix`. Aborts the fiber if
`prefix` is not a string.

### toString

Returns the string itself.

### bytes

A [Sequence](help://wren:core:Sequence) of the string's raw bytes, as
numbers, ignoring UTF-8. Besides the usual sequence methods it can be
subscripted to read one byte, and its `count` is the length in bytes —
unlike the string's own `count`, it does not have to walk the string.

```wren
System.print("hello".bytes[1])     //> 101
System.print("héllo".bytes.count)  //> 6
System.print("hi".bytes.toList)    //> [104, 105]
```

### codePoints

A [Sequence](help://wren:core:Sequence) of the string's code points, as
numbers. It iterates and subscripts like the string itself, but gives each
code point's number instead of a one-character string. Subscripts are still
byte offsets; one that is not the start of a valid UTF-8 sequence gives `-1`.

```wren
var bear = "(ᵔᴥᵔ)"
System.print(bear.codePoints[0])      //> 40
System.print(bear.codePoints[4])      //> 7461
System.print(bear.codePoints[2])      //> -1
System.print(bear.codePoints.toList)  //> [40, 7508, 7461, 7508, 41]
```

### split(delimiter)

Splits the string at every occurrence of `delimiter` and returns the pieces
as a list of strings. Adjacent delimiters give empty strings, and a string
without the delimiter gives a one-element list.

```wren
System.print("abc abc abc".split(" "))  //> [abc, abc, abc]
System.print("a,,b".split(","))         //> [a, , b]
System.print("abc".split(","))          //> [abc]
```

Aborts the fiber if `delimiter` is not a non-empty string.

### replace(from, to)

Returns a new string with every occurrence of `from` replaced by `to`.

```wren
System.print("abc abc abc".replace(" ", ""))  //> abcabcabc
```

Aborts the fiber if `from` is not a non-empty string or `to` is not a
string.

### trim()

Returns a new string with whitespace — spaces, tabs, carriage returns and
line feeds — removed from both ends.

```wren
System.print(" \nstuff\r\t".trim())  //> stuff
```

### trim(chars)

Returns a new string with every code point that appears in `chars` removed
from both ends. Aborts the fiber if `chars` is not a string.

```wren
System.print("ᵔᴥᵔᴥᵔbearᵔᴥᴥᵔᵔ".trim("ᵔᴥ"))  //> bear
System.print("--title--".trim("-"))       //> title
```

### trimEnd()

Like `trim()`, but only removes whitespace from the end.

```wren
System.print("[" + "  hi  ".trimEnd() + "]")  //> [  hi]
```

### trimEnd(chars)

Like `trim(chars)`, but only removes from the end.

```wren
System.print("ᵔᴥᵔᴥᵔbearᵔᴥᴥᵔᵔ".trimEnd("ᵔᴥ"))  //> ᵔᴥᵔᴥᵔbear
```

### trimStart()

Like `trim()`, but only removes whitespace from the start.

```wren
System.print("[" + "  hi  ".trimStart() + "]")  //> [hi  ]
```

### trimStart(chars)

Like `trim(chars)`, but only removes from the start.

```wren
System.print("ᵔᴥᵔᴥᵔbearᵔᴥᴥᵔᵔ".trimStart("ᵔᴥ"))  //> bearᵔᴥᴥᵔᵔ
```

### *(count)

Returns a new string containing this one repeated `count` times; `0` gives
the empty string. Aborts the fiber if `count` is not a non-negative integer.

```wren
System.print("ab" * 3)       //> ababab
System.print("-" * 10)       //> ----------
```
