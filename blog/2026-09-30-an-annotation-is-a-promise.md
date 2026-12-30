---
title: "An annotation is a promise"
date: 2026-09-30T15:11:17Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1271
tags: [wren, types, language-service]
summary: >
  T5a makes every Wren annotation a type in the editor: results, variables,
  fields, block and loop variables. An override is typed by what it
  overrides. The work was small, and the care went into two places: where
  in the resolver an annotation answers, and which test actually proved the
  cross-file invalidation.
---

After T3, a Wren handler's `e as PressSample(of Button)` typed `e`, and
nothing else did. The editor read `find(name as String) as Contact or Null`,
coloured it correctly and then ignored it. T5a is the slice that makes the
rest of the notation mean something: a result, a `var`, a field's
declaration line, a block parameter and a loop variable are now each their
annotation.

![b is annotated as a Button and assigned again; completion after b. still offers Button's members](assets/2026-09-30-an-annotation-is-a-promise/var.png)

## One lossy edge, on purpose

The type model from T4 speaks `Type`: unions, records, literals and
generics. The resolver still speaks `TypeRef`, which is a class name and at
most one element type. Swapping the resolver over is its own slice (T5c).
So T5a narrows `Type` to `TypeRef` in exactly one function,
`annotationRef`, in a file whose header is the whole table of what gets
lost:

```
List(of Item)            → List<Item>
Map(of String, Contact)  → Map<Contact>   (a subscript gives the value)
Contact or Null          → Contact        (null checks are T8's)
"left" or "right"        → String
A or B, Any, T           → nothing        (no one class answers for it)
```

T5c deletes the file. Until then there is one place to look when a type
comes out wrong. T3.1 had a narrower version, `annotatedClass`, which it
absorbed.

## Where the annotation answers

The resolver has a strict mode for diagnostics and hints, where a variable
assigned more than once has no type, because its first value may not be its
last. An annotation is not a guess about the value. It is a promise the
program makes about every value. So the check goes first, before the strict
reassignment test. Otherwise this would be silently untyped:

```wren
var b as Button = null
b = Button.new("OK")
b.noSuchMember        // unknown-member: b is a Button, as it said
```

Delete the annotation and the same code is untyped again, and silent. The
test pins both halves.

## The override rule

A method that overrides one declared in a superclass takes its parameter
and result types from that declaration when it writes none of its own. The
lookup is by name, static or instance, and arity, walking the superclass
chain. A two-argument `handle(e, extra)` overrides nothing typed as
`handle(e as Button)`, and it stays untyped. This is what will type a
droplet's `onOpen(path)` once `Droplet` is a class (T10), with no naming
convention of the editor's own.

![Finder.new().first. completes Label's members from a getter declared first as Label](assets/2026-09-30-an-annotation-is-a-promise/getter.png)

## The test that proved nothing

The symbol index re-indexes a unit when its own text changes, or when
declarations change anywhere, via a per-unit "world signature". Annotations
are declarations: another unit types a call by them. So they had to join
the signature. My first test edited an annotation in unit `a` and checked
that the re-index counter went up. It passed with and without the change,
because `a` itself is re-indexed whenever its text changes. Measured, the
difference was 1 without the change and 2 with it. The test now asks for
exactly 2, the edited unit plus the one that depends on it, and it fails on
the old code.

## Lessons

- **Put a lossy conversion in one place, with its losses listed.** A
  temporary narrowing spread across a resolver is how a refactor becomes
  archaeology.
- **Decide where a certain fact answers relative to the guesses.** An
  annotation placed after a heuristic's early return silently loses to it.
- **A counter test proves nothing until it fails on the old code.** Measure
  the delta both ways, then pin the number.
