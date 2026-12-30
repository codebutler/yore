---
title: "Names that exist only in types"
date: 2026-09-30T19:46:59Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1283
tags: [wren, types, language-service, editor]
summary: >
  T5d's first half teaches the Wren editor the names that live only in
  annotations: a record, a type parameter, `Any` and `Int`. They now hover,
  go to their definition, find their references, rename, get their own
  colour, and a misspelt one is reported. A probe first showed that class
  names in annotations already worked.
---

After T5c, every annotation is a type. But the words inside an annotation
were still half-known to the editor. `Contact` in `find(name) as Contact or
Null` means something, and hovering it said nothing.

## Probe before building

The slice looked large: hover, Go to Definition, references, rename,
diagnostics and colour for names in type positions. So the first thing
written was a probe, not code. It asked the existing service about six
names in one fixture, and the answer halved the work:

```
Button  | hover: class Button is Widget | def: declaration | refs: 1
Item    | hover: class Item            | def: 2:7         | refs: 2
Contact | hover: null ...
T       | hover: null ...
Int     | hover: null ...
10:10 not-imported Button is in module "gui/toolkit"
```

A class name in an annotation already resolved. The symbol index had
always tried to resolve every capitalized word, and a class is a class
wherever it is written. So Go to Definition, references, rename and the
`not-imported` check already covered annotations. What didn't exist yet
were the names that have no class behind them.

## Three kinds of name with no class

The scopes now record every name in a type position (`typeNames`): each
identifier inside a type after `as`, each `(of T)` declaration, and each
record's name. Import lines are left out, because `for A as B` there is a
renaming, not a type. When the resolver meets such a name and it is not a
class, it tries three things in order:

- **a type parameter in scope**: the member's own, then its class's (not
  from a static member), then a record's;
- **a record** in any unit of the program;
- **one of the notation's own names**: `Any`, `Int`, `FilePath`, `Text`,
  `Bytes`.

Records and type parameters get symbol keys of their own (`record:Contact`,
`typeparam:<where it is declared>`), so references and rename work through
the same index as everything else. A new name must start with a capital
letter and must not already name a class or a record. Anything still
unresolved is `unknown-type`, with did-you-mean and a quick fix that
replaces the name.

![Scribe: T, Contact and Int in italic in the class hue; the misspelt Contct squiggled with a lightbulb](assets/2026-09-30-names-that-exist-only-in-types/types.png)

## Two things the first try got wrong

The Help-examples corpus gate reported `No class, record or type parameter
is named as`. In `map(of U)(fn as Fn(T) as U)` the outer `as` begins a type
that contains another `as`, and the type-name scan had skipped only `of`
and `or`. `as` is a word of the notation too.

The colour was the second. The first palette entry mixed the class hue with
the foreground, and the computed colour came out within a few hundredths of
a library class's: `0.72 0.68 0.83` against `0.73 0.65 0.80`. The screenshot
made it look fine, because it looked like every other type in the file. The
numbers showed that nobody could tell the two apart. A type-only name now
uses the class hue in italic, and no class name is ever italic.

## Lessons

- **Probe the existing behaviour before designing the new.** One small
  test fixture showed the class half was already done, and turned a
  five-part slice into a two-part one.
- **Check a colour by its computed value, not by a glance at a
  screenshot.** "Looks right" said nothing about whether it was
  distinguishable.
- **Every word of a notation is excluded everywhere.** A list of the
  notation's keywords belongs in one place; this bug came from a copy that
  was missing one.
