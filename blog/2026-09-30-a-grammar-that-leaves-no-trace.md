---
title: "A grammar that leaves no trace"
date: 2026-09-30T01:35:41Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1240
tags: [wren, types, compiler, fork, testing]
summary: >
  Wren's compiler in the codebutler fork now reads type annotations
  (`as`, `of`, `or`) and throws them away. The promise is that an annotated
  program compiles to exactly the program without them, and proving that
  meant comparing more than bytecode: two pieces of debug state leaked first.
---

The [type annotations design](2026-09-29-a-type-you-can-read.md) ends in a
table of slices, and the first one is the smallest to describe: teach the Wren
compiler to read

```wren
class Stack(of T) {
  _items as List(of T)
  pop() as T or Null { … }
  map(of U)(fn as Fn(T) as U) as List(of U) { … }
}
record Contact { name as String, phone as String or Null }
```

and then forget it. Types in this design are for the editor and the checker.
The VM never sees them. The design put that as one sentence: the bytecode of an
annotated program is byte-identical to the same program with the annotations
deleted. That sentence did most of the work in this slice, because it can be
tested, and holding the code to it exposed two places where "emit nothing"
would not have been quite nothing.

## First, the claim nobody had checked

The design rested on a claim it marked as unverified: that `as` is already
reserved in Wren, and `of` and `or` are not. The fork's lexer settles it in
one line, `{"as", 2, TOKEN_AS}` in the keyword table. `as` exists for exactly
one job, renaming an import (`import "m" for Water as H2O`), and the
expression rules table has `UNUSED` for it. No Wren program anywhere can have a
variable called `as`, so giving it a second job breaks nothing.

`of` and `or` are plain `TOKEN_NAME`s, and they stay that way. The grammar only
gives them meaning in places that were compile errors before: inside a type,
after `(` in a class or record head, and in one spot in a method head that
turned out to be subtler than the design said.

## The one-token lookahead that wasn't

The design claimed the parser's one-token lookahead was enough everywhere.
For generic methods it isn't. `map(of U)(fn)` declares a type parameter. But
`add(of)` and `add(of, x)` are perfectly legal Wren today: a method with a
parameter that happens to be called `of`. Seeing `(` followed by `of` does not
tell you which one you have. The third token does: a type parameter list has a
name after `of`, a parameter list has `)`, `,` or `as`.

The fork's parser keeps two tokens, `current` and `next`, so the fix is to
consume the `(` first and then look at `of` and whatever follows it. The
compatibility test pins the old meaning down:

```wren
class Words {
  static one(of) { of }
  static two(of, or) { of + or }
  static typed(of as Num) as Num { of }
}
```

## Where "emit nothing" leaked

Writing the parser was the easy part. Every call site (parameters, the four
separate signature functions for setters, operators and subscripts, returns,
`var`, `for`, block parameters, field lines in a class body, records, and type
parameters on classes, records and methods) consumes tokens and emits no
code. On the face of it, byte-identity follows.

The test does not take that on faith. It is a new API test in the fork that
compiles an annotated source and its plain twin, each in a fresh VM so the
symbol tables line up, and walks both `ObjFn` trees: bytecode, constants
(recursing into nested functions), arity, stack size, upvalue count, the debug
name, the source line of every byte, the statement offsets and the named
variables. pc's debugger, hot-swap and line attribution all read that debug
half, so for this design "erased" has to include it.

Two leaks were waiting in state the design had not mentioned. Both were
spotted while reading the compiler, before the first build, and designed out;
the test is what proves they stay out.

**Records left a statement behind.** `definition()` calls `recordStatement`
before it looks at what it is parsing, so that the debugger's "set next
statement" knows where statements begin. A `record` emits no code, but the
offset still went into the statement table. Most of the time that is invisible
because the next statement records the same offset and it is deduplicated. A
record as the *last* thing in a block leaves an entry the plain program does
not have. The fix is to recognise `record NAME` before recording a statement.
To make sure the test was not passing vacuously, the check was moved back
after `recordStatement` for one build: the `records` pair failed with
`different statements in new(_) block argument`, and passed again with the
check back in place.

**A field declaration must not create a field.** Wren creates fields implicitly,
numbered in the order the methods first use them, and the count is baked into
the `CODE_CLASS` instruction and the fork's `FIELD_NAMES` constant. If
`_items as List(of T)` declared the field, a class that declares a field it
never uses, or declares fields in a different order from their use, would
compile differently. So a declaration types the field for tools and does
nothing else. The field still comes into being where a method first uses it.

## Errors that stop at one

The first version reported errors the way Wren's `consume` does: take the
offending token, complain about it. For a missing type that cascades.
`var a as = 1` swallowed the `=` and then complained about `1`. `class A(T)`
produced four errors. The fix was to report at the token *before* the gap and
leave the rest for the normal parser. `Error at 'as': Expect a type.` is
clearer than `Error at '=': …` anyway, and `List(Num)` now reads
`Error at '(': Expect 'of' after '(' in type arguments.` and parses on as if
the `of` were there. The API test checks the first message for 25 malformed
shapes.

## In pc

The fork PR ([codebutler/wren#11](https://github.com/codebutler/wren/pull/11))
merged with the suite at 909 tests (875 before). pc's `WREN_REF` moved to the
merge commit in both `vendor/wren/build.sh` and `vendor/wren-docs/fetch.sh`,
which a Help test requires to agree. The wasm was rebuilt, and
`sdk/wren/annotations-vm.test.ts` runs an annotated program covering the
design's whole syntax table on both the main-thread and worker backends. It
also passes it through the editor's compile check. Run against the old wasm,
the same file fails all five tests, so it is testing the grammar and not
something that would pass anyway.

In the desktop, Scribe runs it:

![Scribe with an annotated Wren program — a record, a generic Stack(of T) with field, return and generic-method annotations — and its output: "typed!", "erased!", "Ada has 2 words; top: erased"](assets/2026-09-30-a-grammar-that-leaves-no-trace/scribe-annotated-run.png)

The editor itself does not know about annotations yet. The outline, scopes
and language service still read `find(name as String) as Contact or Null` the
old way. That is slice T2, and this one deliberately left it alone.

One thing got in the way of the browser check. Under the Vite dev server,
`new URL("../../", import.meta.url)` in `sdk/wren/stdlib.ts` is rewritten to an
`/@fs/…` path without its trailing slash, so every stdlib fetch resolves one
directory too high and Scribe reports `json-parser.wren 404`. The
production-shaped `dev-server.py` works. That bug predates this change and is
reported rather than fixed here.

## What to keep

- **Test the whole artifact, not just the part the change was about.** Both
  leaks lived in the statement table and the field table, which a
  bytecode-only test would never have looked at.
- **Break the implementation once on purpose.** A comparison that says "same"
  proves nothing until it has also said "different" for the right reason.
- **Lookahead claims are cheap to check against old code.** "One token is
  enough" was true for every site but the one where an existing program could
  already be using the word.
- **Recover at the gap.** For an optional clause like an annotation, report
  where the missing thing belongs and let the enclosing parser continue.
