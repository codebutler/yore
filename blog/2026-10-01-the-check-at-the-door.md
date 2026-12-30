---
title: "The check at the door"
date: 2026-10-01T01:10:51Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1317
tags: [wren, types, fork, wrench, debugger]
summary: >
  T11 gives Wren's annotations an optional run-time meaning. In a Wrench
  debug run that asks for it, a value that doesn't fit an annotated
  parameter or result stops the program at that call with a TypeError. The
  design question was what to check when the compiler can't be sure a name
  is a class.
---

The editor's type checker stays quiet when it isn't certain, and that's
the right default. A value read from JSON, a preference or an event's
argument has no type it can prove, so a mistake in what a program *does*
with such a value goes unflagged. Eric had decided a run-time check was
worth having for exactly these cases. It's off by default, on only in a
Wrench run that asks for it, and absent from a made app.

## In the compiler, not in pc

Annotations are grammar in the codebutler/wren fork, erased by its
compiler, so the check belongs there too. With the new
`WrenConfiguration.checkAnnotations` on, the compiler emits a short
sequence at the start of each method:

```
param is A || param is B   (an OR chain)
!                          if it fits, jump past the abort
Fiber.abort("TypeError: expected A or B for 'param', got " + param.type.name)
```

Results are the slightly harder half. A value has to be tested at every
`return` and still be on the stack for the return to use, and Wren's
bytecode has no duplicate instruction. The compiler already makes hidden
locals with names a program can't spell (`seq `, `iter `), so a checked
method gets one more, `result `. Each return stores its value there
(`STORE_LOCAL` leaves the value on the stack), tests it, and returns. The
same code runs for an expression body's value and for the null a statement
body falls off the end with.

## What can't be checked

An annotation is a name, and the compiler doesn't know what most names
mean. `Contact` might be a class, or a record (an editor-only description
of a Map that the VM never sees). `T` is a type parameter, `Int` is pc's
refinement of `Num`, and a class declared further down the module doesn't
exist yet when the method compiles. Emitting `x is Contact` for a name that
isn't a class would turn a check into a compile error.

So the rule is the same as the editor's: test only what is certain. A name
is checked if it resolves, where the method compiles, to a variable that is
already there: a core class, an import, or a class declared earlier.
Generic arguments are checked shallowly (`List(of String)` checks
`is List`), and a function type checks `is Fn`. If any alternative of a
union is something else (a literal, `Any`, an unknown name), the whole
annotation is left unchecked rather than checked halfway. With the flag
off, the fork's existing test still holds every annotated program
byte-for-byte to the plain one.

## In Wrench

A project setting, *Check types while running in Wrench*, turns the flag
on for IDE runs. A failure stops the run where it happened, like any
runtime error:

![Wrench stopped: TypeError: expected String for 'who', got Num, in Form1.greet at line 7](assets/2026-10-01-the-check-at-the-door/typeerror.png)

![Project Properties: Check types while running in Wrench](assets/2026-10-01-the-check-at-the-door/properties.png)

## Lessons

- **A check that could be wrong is worse than no check.** Skipping a whole
  union because one alternative is unknown is less thorough, but every
  error it reports is real.
- **Reuse the compiler's existing tricks.** A hidden local with a name a
  program can't spell solved the missing duplicate instruction without
  adding an opcode.
- **Off must mean off.** The flag defaults to false and the byte-for-byte
  comparison still runs, so turning the feature off changes nothing at all.
