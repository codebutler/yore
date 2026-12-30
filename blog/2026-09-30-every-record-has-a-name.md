---
title: "Every record has a name"
date: 2026-09-30T22:42:32Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1307
tags: [wren, types, bindings, records, generator]
summary: >
  T9b gives every option bag the Wren bindings take a real name, writes each
  module out as a readable Wren declaration file, and adds a gate that
  parses those files back and compares them with the descriptors. The gate
  turned up a naming conflict that was also a runtime question, a
  prototype-lookup bug, and a numeric type pc's own reader couldn't read.
---

Until this slice, the Wren bindings' option bags had no names. SIGNATURES
spelled `NavGroup.new` like this:

```
new(opts as { back? as { tooltip as String, icon? as String or Null } or Null, forward? as … })
```

That is a type no program could write, because the notation has no inline
record: a record is something you declare, `record Name { … }`. So a script
couldn't annotate a variable to hold one, and the editor couldn't show you
one. T7b had deliberately deferred the fix to this slice: name the records
once, together with the declaration files, rather than have the generator
invent names first.

## The name was already there

Almost every one of these shapes already had a TypeScript name. `NavGroup`'s
constructor takes a `NavGroupOptions`. The generator had simply flattened it
into fields and dropped the name. The first change carries the name through
the IR (`{ k: "record", name, fields }`), into the descriptors
(`t.record({ … }, "NavGroupOptions")`), and into the type model, whose
printer already wrote a named record by its name.

Then generation became strict. An object type crossing to Wren without a
name now fails with a message telling you to name it. The first run
failed on eighteen shapes that really were anonymous, such as `{ from, to }`
for a text range and `{ x, y }` for a cursor position. Each got an exported
interface in its own module. Five more crossed as `Omit<…>` or `Partial<…>`
and were about to be named `Omit` and `Partial`. They got aliases of their
own, like `TrayIconPatch` and `WindowFrameStyle`.

A second rule came with the first: a record's name is global in Wren (you
write `opts as NavGroupOptions` with no import), so one name must have one
shape, and it must never be a class's name. That rule failed on a whole
batch of names at once.

## Twins

They were `MailItem`, `DocumentTab`, `FileIcon` and others like them.
Each is a TypeScript interface that one member *returns* and another
*takes*. The generator already treated those two directions differently: a
returned interface becomes a value class, and a taken one becomes a record.
So `ScreenBounds` was a class when `CodeEditor.caretBounds()` gave you one
and a record when `ColorPicker.open(anchor)` took one.

The quick fix was to drop the record's name whenever it matched a class,
and generation passed. The round-trip gate (below) then found 37
declaration heads with inline `{ … }` types that nothing could parse. The
quick fix had brought back the anonymous records that the first rule had
just banned.

What settled it was a runtime question: can you pass the `ScreenBounds`
you got from `caretBounds()` straight to `open(anchor)`? It turned out the
runtime had always allowed it. `Ensure.map` accepts a generated value, and
`Refs_.record` sends a value as its fields. So the twins really are one
type, and the rule became this: a record may share a value class's name
when its fields are the value's fields (the value may carry more optional
ones, like an event sample's `source`). The type checker also learned that
class `X` fits the record `X`. The alternative was to give the taken side
a different TypeScript name, which would have meant inventing names.

```wren
var bounds = editor.caretBounds()
if (bounds != null) picker.open(bounds)                              // fits
picker.open({"left": 0, "top": 0, "rigth": 10, "bottom": 10})
//                                ^ ScreenBounds has no key "rigth". Did you mean "right"?
```

## Names a program can write

The library now collects every named record the bindings use, so a program
can annotate with one and needs no import. Hover shows its keys, and Go to
Definition opens its generated declaration:

![Hover on MessageBoxOptions: its keys, "the desktop library's"](assets/2026-09-30-every-record-has-a-name/hover.png)

![F12 opens record MessageBoxOptions { title as String or Null … }](assets/2026-09-30-every-record-has-a-name/record.png)

F12 at first did nothing on a record name, even though the unit test
passed. The test put the caret at the start of the word, and the editor
puts it wherever you click. `tokenIndexFrom` returns the first token that
starts at or after an offset, so from the middle of a word it found the
*next* token. This had affected every type name, user records included,
and nothing had covered it until a mouse was involved.

## Declaration files, and the gate that reads them

`bun run build:wren-bindings` now also writes
`docs/wren/declarations/<module>.wren`: each module's records, then its
classes as body-less annotated Wren, 50 files in all. They come from the
same printer as the editor's declaration tabs, so the two can't disagree.
`bun run typecheck` checks that they are current.

![The ColorPicker declaration: value(color as Color) as ColorPicker](assets/2026-09-30-every-record-has-a-name/colorpicker.png)

The gate, `declarations.test.ts`, parses every file back with the
language's own reader and compares each record field, superclass, parameter,
result and type parameter with what the descriptors say. The first run
failed in more than a dozen files. Some of those failures were the test's
own, because it didn't yet know the documented printing rules (a trailing
optional parameter is written without `or Null`). Once it did, what was
left were real defects:

- **`toString` had no type.** `desc.fields["toString"]` found
  `Object.prototype.toString`, a function, and treated it as the field's
  type. The lookups now use `Object.hasOwn`.
- **A `t.text` getter printed as `Printable`.** A `text` property takes
  any value's text, but reading it gives back a String. The signature
  printer now says so.
- **Fluent methods had no result.** `moveTo(x, y)` returns the `Path` it
  was called on, but its head didn't say so. The heads now end
  `as Path`, and declaration tabs show it too.
- **`level as 3 or 1 or 2 or 4 or 5 or 6`.** Number-literal unions came
  out in TypeScript's internal order, and pc's outline reader stopped at the
  first number, so the rest of the line became five members called `or`.
  The reader now accepts number literals, and the generator sorts them. The
  fork's compiler still rejects them (open question 8 in the design).

## Lessons

- **When a name clashes, ask what the runtime does.** The name clash
  looked like bookkeeping, and the question that settled it was whether a
  value could be passed where the record is taken. The runtime already
  said yes.
- **Check a rule at the end of the pipeline too.** The ban on anonymous
  records was checked where records are made, and a later pass then undid
  it. The final walk over the IR now checks it as well.
- **Parse your printed output back.** Printing hid four bugs: the output
  looked plausible, and in one case pc's own reader couldn't read it.
- **Test with the positions the UI sends.** A caret at the start of a word
  isn't where a mouse puts it.
