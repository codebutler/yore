---
title: "The editor learns to read types (without believing them yet)"
date: 2026-09-30T02:20:54Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1247
tags: [wren, types, language-service, outline, codemirror]
summary: >
  The VM accepted Wren type annotations; pc's editor did not. A generic class
  vanished from the outline, a return type became three getters, and `or`
  was reported as a missing method. T2 teaches the outline, scopes, Help's
  parser and the tokenizer the notation, and deliberately infers nothing from it.
---

After [the grammar landed](2026-09-30-a-grammar-that-leaves-no-trace.md), the
Wren VM compiled

```wren
class Stack(of T) is Store(of T) {
  _items as List(of T)
  pop() as T or Null { … }
  map(of U)(fn as Fn(T) as U) as List(of U) { … }
}
```

and ran it. The editor around it had never seen any of this. Slice T2 of the
[type annotations design](../docs/superpowers/plans/2026-09-29-wren-type-hints.md)
is the unglamorous one: make every part of pc that reads Wren source read the
notation correctly, and still take no type from it. Using the types comes in
later slices, and there is a reason to do it in this order. A type the editor
misreads today would be a wrong type tomorrow.

## Measure first

The design had measured two failures (a head running on past `)`, a typed
parameter counted twice). Rather than fix those two and hope, the first step
was a throwaway probe. It ran the real outline, scopes, diagnostics, semantic
tokens and inlay hints over one annotated file and printed everything.

The worst of it was not in the design.

```
OUTLINE
LOCALS module:total module:s local:n … param:n param:as param:Num param:or param:Null param:i
DIAGNOSTICS
```

The outline was empty. Both classes had disappeared, because the outline's
class reader expects `is` or `{` after a class name and gave up on
`class Stack(of T)`. Every feature that hangs off the outline went with them:
the Outline tree, folding, member colouring, completion of the class's own
members. The block `{|n as Num or Null, i| … }` had five parameters, three of
them named `as`, `Num` and `or`. The empty diagnostics list only looked like
good news: with no classes, no rule had anything to check.

Once the class reader knew about `(of T)`, the diagnostics woke up and
complained honestly:

```
9:18  unknown-name Stack has no member named of; this line fails when it runs.
17:14 unknown-name Stack has no member named or; this line fails when it runs.
```

## One reader, one list of words

Two changes carry most of the slice.

**`typeEnd`** in `sdk/wren/outline.ts` is the only token-level reader of the
notation: given the token after an `as`, it returns where the type ends,
following `or`, `(of …)`, `Fn(…) as …`, string literals and grouping, and
never leaving the line. The outline uses it for parameters, returns, type
parameters and their bounds, superclass arguments, declared fields and
records. Scopes use it for `var`, `for` and block parameters. Nothing else
parses types. The outline keeps each type's text and offsets and nothing
more. Interpreting them is T3's and T5's job.

**`typeWords`** is a set of token offsets in `scopes.ts`: every `of` and `or`
inside a type, the `record` keyword, and a record's field names. It follows a
precedent the code already had. Attributes (`#doc`, `#!test(…)`) are listed
the same way, and the symbol index skips them because they are "not code".
That turned out to be the whole fix for the diagnostics. Every rule only
checks tokens the index recorded, so one `continue` in the index silenced
every false report at once, with no per-rule special cases.

The rest was small and specific:

- A `var x as T = v` kept its initializer only if `=` came right after the
  name, so an annotated `var` lost its value. The same was true of
  `for (c as T in list)` and its sequence.
- Inlay type hints now skip a name whose annotation already says its type.
  The first version of that test passed without the guard, because every
  annotated `var` in the fixture had a literal or `Foo.new()` initializer,
  and those are never hinted anyway. A line whose type comes through
  another variable fixed that, and removing the guard now fails the test.
- Help's reference parser matched member heads with a regex that allowed
  nothing between `)` and `{`, and used `[^)]*` for parameters. That breaks
  on `Map(of String, Num)`. It now scans balanced brackets and shows members
  by their names, so Help stays as it was until T7 prints types.
- `memberHead` guessed "getter or method" by looking for a `(` after the
  name, which a generic getter (`static empty(of X) as List(of X)`) fooled.
  The outline already records whether a member was written with a parameter
  list, so it uses that now.
- A review before opening the PR found one more of the same kind. The
  unused-variable quick fix also looked for `=` right after the name, so on
  `var n as List(of Num) = [1, 2]` it deleted `var n` and left
  `as List(of Num) = [1, 2]` behind. Two rules had made the same assumption
  in two files, and the probe had not exercised a quick fix.
- Records became rows of the code Outline, with their fields under them.
- CodeMirror's Wren tokenizer colours `of` after `(` and before a name,
  `or` inside a type, and `record` at the start of a line.

`OutlineMember.params` stayed a list of names, as every caller already used
it, and the typed list sits beside it as `parameters`. That is a small change
from the design, which planned to reshape `params` itself.

## Before and after

The same annotated file in Scribe on the base revision and on this branch:

![Before: Scribe's Outline panel is empty and the code has no semantic colouring, because the generic class was not recognised](assets/2026-09-30-the-editor-learns-to-read-types/scribe-before.png)

![After: the Outline lists the Contact record with its fields and the Stack class with its members; folding and semantic colours are back, and the program runs](assets/2026-09-30-the-editor-learns-to-read-types/scribe-after.png)

One mistake worth recording. Zoomed into those screenshots, `of` and `or`
looked like plain text, and I began hunting for why the tokenizer was not
applied in the live editor. Asking the page what the spans actually were
settled it at once: `or` had the keyword class and the same
`rgb(120, 180, 255)` as `as`. Reading pixels off a scaled PNG is not
evidence about colour. Reading the computed style is.

## What to keep

- **Probe the whole pipeline before fixing the reported bug.** The design
  named two outline failures. The probe found the one that mattered more,
  whole classes missing, in the first run.
- **An empty error list is a result only if the checker had something to
  check.** Zero diagnostics on a file with zero outlined classes meant
  nothing.
- **Reuse the precedent the code already has.** Treating type words like
  attributes, "not code", fixed every rule through one line in the index.
- **Make a test fail before trusting it.** The hint guard's first test would
  have passed with the guard deleted.
