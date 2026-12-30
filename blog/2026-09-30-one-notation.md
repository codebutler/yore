---
title: "One notation"
date: 2026-09-30T21:00:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1296
tags: [wren, types, language-service, editor]
summary: >
  T7a makes the Wren editor show every type the way a program writes it.
  Hover, signature help, declaration tabs and the bindings' SIGNATURES.md
  now all speak the annotation notation. Getting there took a new Map
  spelling, a bracket-aware label reader, and a declaration view that had
  been dropping overloads and subscript indices without anyone noticing.
---

Until this slice, the Wren editor spoke three dialects of type. Hover said
`words: List<String>`. The bindings' signature lines said
`read(path: path) → string`. A declaration tab showed
`// read(path: path) → FileEntry` in a comment above a bare `read(path)`.
None of them was Wren, and none could be pasted into a program. Since T1,
the language has had its own way to write a type, and T7a makes it the only
one the editor uses.

![Hover: (variable) ages as Map(of String, Num)](assets/2026-09-30-one-notation/hover.png)

## One printer, and a Map with keys

The type model already had a printer, `printType`, which writes the
notation, so the swap looked like one line: make `label` call it. The
reviewer pointed out the catch before any code changed. `label` spelled a
Map by its value (`Map<Contact>`), because the service never read a map
literal's keys. In the notation, `{"a": 1}` would have become
`Map(of Any, Num)` on every hover. So the first change was to read the keys
too, with the same rule as the values: every key certain, and all of one
class. A literal's keys are nearly always Strings, so it is now
`Map(of String, Num)`. A class whose arguments are all `Any` prints bare,
which keeps an untyped Map a plain `Map`.

Hover now uses `as` as well, `(variable) words as List(of String)`. The
exception is a class object, which isn't a type you could annotate with, so
it keeps `: class Button`.

## The reader that had to learn brackets

Signature help highlights the parameter being typed by splitting the label
into spans. The old splitter counted parentheses and commas, which was
enough for `insert(index: num, item: any)`. The new labels are harder:

```
Sequence.map(of U)(transformation as Fn(String) as U) as Sequence(of U)
```

The first parenthesis is now a method's own type parameters, a record type
brings commas inside braces, and a literal type can put a comma inside
quotes. `parameterSpans` now skips a leading `(of …)` group and tracks all
three kinds of bracket and quoted text. It was rewritten before the
signature lines were regenerated, so every signature-help test ran against
the new shape from the start.

![Signature help: the active parameter is the whole transformation as Fn(String) as U](assets/2026-09-30-one-notation/signature.png)

The bindings' `typed` lines use the same printer, and a parameter drops its
`or Null`: a trailing optional is already the shorter arity, which is a
signature of its own. `SIGNATURES.md` is regenerated in the notation,
2,671 lines of it.

## What the declaration view had been hiding

A declaration tab now builds real annotated heads from each member's own
types: `class List(of T) is Sequence(of T) {`,
`static filled(of E)(size as Num, element as E) as List(of E)`. The first
render showed two things the old comment-based view had hidden. Core
subscripts came out as `[] as T`: their names came from a helper that only
read parentheses, so `[index]` had never had a parameter. And the view
wrote one member per name, so `sort()` appeared and `sort(comparer)` did
not. Both were fixed. Every overload is now its own head, and a subscript
gets its index.

![The List declaration tab: class List(of T) is Sequence(of T), filled(of E)(…), [index as Num]=(value as T)](assets/2026-09-30-one-notation/declaration.png)

## Lessons

- **Printing a type is a design decision, not formatting.** A printer that
  can say only what the model knows turned "Map by its value" into a gap in
  what the model inferred.
- **Change the reader before the writer.** Signature-help labels are parsed
  as well as displayed. Updating the parser first meant the tests caught the
  new shape, instead of a highlight landing on the wrong parameter.
- **A new rendering is a new test.** The declaration view had been dropping
  overloads and subscript indices all along. Showing real types was what
  made that visible.

## T7b: the tag, and a measurement that said no

`@wren-type`, the generator's last-resort tag, had its own small language,
`list(num)` and `optional(path)`. It now takes the notation too
(`@wren-type keys = List(of Printable) or Null`), and the old spelling is
refused with a message pointing at the new one.

The design also asked for annotated heads in the Wren the VM compiles at
boot, with a condition attached: drop them if the stdlib's load time moves
by more than 5%. The first measurement was not a measurement at all. Both
modes failed to compile, because `createTestVM` caches the stdlib's
modules, so the "plain" runs were compiling the annotated source. The error
also turned up a real gap: the printer writes a heading level as
`1 or 2 or 3`, which pc's parser accepts and the fork's compiler rejects.

With the cache bypassed and the two modes alternated, compiling all 47
modules cost about 2.5% more. Emitting them cold, which is what a page
actually does once, cost 35% more: a median of 21.6 ms became 29 ms, over
ten fresh processes each. That is about 11% on the stdlib's cold boot, over
the budget, so the annotated heads were dropped. A warm benchmark would
have said yes. The cold one is the number that describes the user's boot.
