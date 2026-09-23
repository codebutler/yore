# Font

A `Font` is a typeface, a size in pixels, and three styles (bold, italic,
underline), as one value. It is immutable: the `with…` methods return a new
Font and leave the old one alone, so changing a font always reads as an
assignment.

```wren
var f = Font.new("serif", 18)
var heading = f.withBold(true).withSize(24)
System.print(f) //> serif 18px
System.print(heading) //> serif 24px bold
```

In Wrench, every control with text has a `font`, and a
[PrintDocument](help://wren:model:wrench:PrintDocument) sets one per line.
[Dialog.pickFont](help://wren:desktop:Dialog) asks the user for one.

```text
Title.font = Title.font.withSize(24).withBold(true)
```

The faces are the desktop's own: `""` (the default, VT323), `"display"`,
`"code"`, `"classic-mono"`, `"serif"`, `"workbench"`, `"technical"`,
`"chat"` and `"handwriting"`. A Wrench control or a PrintDocument refuses a
name that is not one of them.

### Font.new(name, size)

A Font in face `name` at `size` pixels, with no styles. `size` must be a
number above 0.

```wren
System.print(Font.new("", 14)) //> default 14px
```

### Font.new(name, size, bold, italic, underline)

A Font with every part given. The three styles are
[Bool](help://wren:core:Bool)s.

```wren
System.print(Font.new("code", 12, false, true, false)) //> code 12px italic
```

### name

The face: `""` for the default, or one of the names above.

### size

The size in pixels.

### bold

`true` when the text is bold.

### italic

`true` when the text is italic.

### underline

`true` when the text is underlined.

### withName(name)

A copy in face `name`.

### withSize(size)

A copy at `size` pixels.

### withBold(bold)

A copy, bold or not.

```wren
var f = Font.new("", 14)
System.print(f.withBold(true).bold) //> true
System.print(f.bold) //> false
```

### withItalic(italic)

A copy, italic or not.

### withUnderline(underline)

A copy, underlined or not.

### ==(other)

`true` when `other` is a Font with the same face, size and styles.

```wren
System.print(Font.new("serif", 18) == Font.new("serif", 18)) //> true
```

### !=(other)

`true` when `==` is not.

### toString

The face, the size and the styles that are on: `serif 24px bold italic`.
