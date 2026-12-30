---
title: "The docs found a bug"
date: 2026-10-01T01:31:43Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1321
tags: [wren, types, docs, help, wrench]
summary: >
  T12 writes down what eleven slices of Wren type hints built: a Types page
  in Help's Language Guide and a Types section in Wrench's help. The first
  example written for the Wrench page was flagged as wrong by the editor it
  was documenting. The checker, not the example, was at fault.
---

The last slice of the Wren type-hints plan was supposed to be the quiet
one. T1 through T11 had built the grammar, the checker, the inference,
records, narrowing, the debugger's typed values and opt-in run-time checks.
T12 was the documentation: a guide page a reader finds under **Wren ›
Language Guide › Types**, and a section in Wrench's own help.

## Examples that run

Every Wren fence in Help is a test. `apps/help/wren-examples.test.ts` runs
each one on the real VM and compares its output against the `//>` comments.
`sdk/wren/language/diagnostics.test.ts` then runs every diagnostic rule over
the same examples and expects zero findings, apart from a short list that
show a mistake on purpose. So the guide's six examples had to do two things:
read as prose, and pass both gates.

That shaped the page. The narrowing example could not be the usual
`if (x == null) return`, because top-level code has nothing to return from.
It became `if (author == null) Fiber.abort("not found")`, which narrows the
same way and runs at the top level. The generics example shows `Stack.new()`
staying a bare `Stack` until something is pushed, because the guide promises
the editor never guesses, and the example has to keep that promise.

## The example that failed

The Wrench help got a short Types section with the most ordinary example
there is: a record, a list of them, and a lookup.

```wren
record Contact { name as String, phone as String or Null }

class Book {
  _contacts as List(of Contact)
  find(name as String) as Contact or Null {
    for (c in _contacts) if (c["name"] == name) return c
    return null
  }
}
```

The corpus gate rejected it:

```
type-mismatch: A Contact does not fit find's result, which is a Contact or Null.
```

The example was right. A Contact obviously fits `Contact or Null`. The
checker had read both sides correctly and still disagreed with itself.

The cause was one argument. When the `type-mismatch` rule checks a
`return`, it asks for the member's declared result with
`memberTypes(cls, m)`. That parses the annotation text, `Contact or Null`,
into a type. Without a resolver, the parser has no idea that `Contact` is a
record, so it reads it as a class named Contact. Meanwhile `c`, typed from
`List(of Contact)` through the loop, was correctly a record. A record is
never assignable to an unrelated class, so the rule reported a mismatch
between two spellings of the same thing.

Everywhere else, the service already passed the resolver (`shallowRecord`)
when it turned annotation text into types. The return rule was the one call
site that didn't. The fix gives `DiagnosticsHost` a `named(name)` that
answers with the record when there is one, and has the rule pass it through:

```ts
const declared = memberTypes(cls, m, (name) => host.named(name)).returns;
```

The regression test is the example itself, in `annotations.test.ts`. It
fails without the line and passes with it.

## Why the earlier slices missed it

T9a's tests covered records in subscripts, in arguments and in
`var x as Contact = {...}`. T8a's tests covered `return` against an
annotated result, but only with classes. No test anywhere returned a record
from a member whose result names one. Each half had been tested, just never
together. It took code that someone would actually write to land on the gap.

## Also written down

T10c and T11 had shipped behavior that Wrench's help didn't mention yet.
Locals and watches now say each value's class (`title as String = "Ada"`).
Enter in Quick Watch evaluates the expression, where before it added a
watch. Completion in Immediate, Quick Watch and the watch line knows the
stopped frame's variables. **Project Properties ▸ Check types while running
in Wrench** turns on the fork's run-time checks for debug runs. Each of
these is now a bullet under Debugging.

## Lessons

- **Docs whose examples are tests are a test suite with a different
  author.** Slice tests are written by whoever built the feature and follow
  the shapes they thought about. A guide example follows the shape a reader
  would type.
- **One parser, many call sites, one forgotten argument.** When a parse
  needs context (here, which names are records), every caller has to supply
  it. A host method that every rule uses is harder to forget than an
  optional parameter.
- **When the docs and the tool disagree, check the tool before rewriting the
  example.** It would have been easy to change the example until the warning
  went away.
