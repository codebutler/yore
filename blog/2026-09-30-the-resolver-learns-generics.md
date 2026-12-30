---
title: "The resolver learns generics"
date: 2026-09-30T15:45:20Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1278
tags: [wren, types, language-service, generics]
summary: >
  T5c replaces the Wren language service's class-and-element type with the
  full type model. A handler's `e.source` becomes the Button it was
  annotated with, a `Stack(of Num)`'s `pop()` is `Num or Null`, and a union
  completes what every alternative has. Along the way a class called `Path`
  collided with a type name the design had reserved.
---

Since the start of the language service, a type has been this:

```ts
interface TypeRef { className: string; static?: boolean; element?: TypeRef }
```

It is one class and, at most, one element type. T4 built the richer model
(unions, literals, records, blocks, type parameters) and T5a narrowed it
back to `TypeRef` in a single, deliberately lossy function. T5c removes
that function and the interface. Every type in the service is now the type
model's.

![In a handler annotated PressSample(of Button), e.source. completes tint, a member only Button has](assets/2026-09-30-the-resolver-learns-generics/source.png)

## Letting the compiler count

A grep for `className` found about 275 hits, many of them unrelated:
`Definition.className`, help references, `classNamed(`. The better count
came from deleting the interface and asking `tsc`. The first run said 24
errors, which was too good to be true. A failed import makes the missing
name `any`, and `any` hides every use. Renaming the imports first gave the
real number, 106. That list is also what makes the change repeatable after
a merge: take the other side, rerun `tsc`, fix what it names.

## Two rules decided once

Before touching the resolver, the questions it asks of a type went into
one tested module, `sdk/wren/typing/ops.ts`: which classes answer a member,
what a subscript and a `for` give, how a hover spells a type, and a
member's declared type as a particular receiver sees it. Two rules live
there so nothing else has to decide them:

- **Null is dropped before a member lookup.** Taken literally, "a union
  offers what every alternative has" makes `find() as Contact or Null`
  offer Object's members only, a regression on the most common annotation
  in the samples. Null checks belong to T8, with narrowing.
- **The spelling stays** `List<Contact>`, and `Map<Contact>` by its value.
  Switching hover text to the annotation notation is T7's job, and doing it
  here would have churned every hover assertion in the tree.

## What generics buy

`asSeenFrom(declared, receiver, owner, env)` replaces the owner class's
type parameters with the receiver's arguments, walking the ancestors so a
subclass's arguments reach an inherited member. With T4's generic samples,
that is the whole payoff:

```wren
okClick(e as PressSample(of Button)) {
  e.source.tint()      // a Button's member: source is T, and T is Button
}
```

A bare `PressSample` gives its bound, Widget. A user's own
`class Stack(of T)` works the same way: `s.pop()` on a `Stack(of Num)` is
`Num or Null`, and `class Shelf is List(of Item)` makes `shelf[0]` an
Item.

Completion needed no renderer change. The completion scope already keys
types by string and builds rows for any type a row leads to, so a union
simply gets one more types entry, keyed by its label, whose members are the
intersection.

## The name the design had already given away

The first run of the corpus gate reported `class String has no member named
new` on `Path.new()` in the Oscilloscope sample and two drawing examples.
The design reserves `Path` as a refinement: a String that names a file. But
`gui/drawing` has had a real class called `Path` since G4. With refinements
applied at lookup, every drawing path became a String.

Two fixes went in. A refinement now names no class wherever a class of that
name exists. And a binding's `t.path` maps straight to String, because it
always means a file path. The naming collision itself was a design question
for the notation's owner.

**Update:** it was settled the same day. The refinement is now `FilePath`, a
plain word nothing else uses, and `Path` is the drawing class wherever it is
written. With no name left to collide, the rule that let a reserved name
give way to a real class was deleted.

## Answers that got more precise

Some test changes were corrections rather than regressions. A hover now
says `arg: Any` where a binding returns any value, and `e: KeySample<Input>`
where the annotation says so. Inlay hints still draw only a class, never
`Any` or a bare `T`, which a reader cannot use.

## Lessons

- **Delete the type and let the compiler list the sites**, but rename the
  imports first. A failed import turns into `any` and hides its uses.
- **Decide the cross-cutting rules in one small module before the big
  edit.** "What does a union answer?" and "what happens to Null?" were
  settled once, with tests, instead of 106 times.
- **A reserved name is only reserved until something else ships with
  it.** Check the library for collisions when a notation claims a word.
