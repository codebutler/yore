---
title: "Writing types down"
date: 2026-09-30T19:56:42Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1284
tags: [wren, types, language-service, editor]
summary: >
  T5d's second half is about the other direction. The editor already reads
  every annotation. Now it helps write them: type names complete after
  `as`, a quick action adds the annotation the service already knows, and
  double-clicking an inlay hint writes it into the code.
---

An inlay hint is the editor telling you something it is sure of. In
`var found = Book.find("Ada")` it draws a faint `: Contact` after `found`.
Until now there was only one thing you could do with that: read it, then
type it out yourself. T5d's second half makes the hint, and the knowledge
behind it, something you can write down.

## Completion knows where a type goes

After `as`, the only names that make sense are type names. So completion
there leaves out locals and methods and lists types in the order a reader
reaches for them:

1. type parameters in scope (the member's, the class's, a record's);
2. the program's records;
3. the notation's own names (`Any`, `Int`, `FilePath`, `Text`, `Bytes`);
4. classes: the program's, then the library's.

![Typing "as Co" after a parameter: the list offers the record Contact first, then library classes](assets/2026-09-30-writing-types-down/complete.png)

The trigger had to widen too. Argument-style completion in Wren editors
opened on a typed character (`(`, `,`, `{` and a few more), and a space is
not one of them. The editor now also opens the list when the line ends in
`as `, `of ` or `or `.

Two places look like types and aren't. On an import line, `for A as B` is
a rename. And `or` means a type only after an `as` on the same line;
`if (a or b)` is not the start of a union. Both got a test before the code
that handles them, because each is the kind of false completion that
teaches people to stop trusting the list.

## Add annotation

Once the service knows a variable's type for certain, writing it is one
edit. The new refactoring sits on the right-click menu and the lightbulb:
**Add annotation: as Contact or Null**. It uses the same strict query the
diagnostics use, so it only offers a type the service could defend. An
untyped or guessed name offers nothing, and so does a class object, since
`as Button` on a variable holding the class `Button` would be wrong.

That strictness showed up straight away in an existing test. The Quick Fix
list for an unused `var` gained a new row, `Add annotation: as String or
Null`, because the variable was a `Map` lookup. It is correct, and the test
now expects it.

## A hint you can double-click

The hint already knows its own text. So each type hint now carries what
it would write (` as Contact or Null`, in the annotation notation rather
than the hover's `: Contact`), and the editor writes it on a double-click.

![After double-clicking the hint: var found as Contact or Null = Book.find("Ada")](assets/2026-09-30-writing-types-down/written.png)

The design question was where the click should go. A round trip, where
the renderer reports "hint 3 was double-clicked" and the app decides what
to do, would need an id, a lookup and an app handler in every Wren editor,
all to perform one insertion the hint already describes. Instead
`CodeEditorInlayHint.insert` is part of the closed value the app hands the
editor. The renderer's hint widget inserts it at its own position as one
ordinary edit (`userEvent: "input.annotate"`). That edit goes through
undo, the change funnel and the next diagnostics pass like any typed text.
A read-only editor draws the same hint, but not as something you can
click.

A double-click was a deliberate choice over a single click. Hints sit
inside the line, where a single click is how you place the caret. A
misplaced single click shouldn't rewrite your code.

## Lessons

- **Complete by position, not just by prefix.** Knowing that the caret is
  in a type does more for the list than any ranking of the names in it.
- **When the value already says what to do, let it do it.** The hint's
  text is the edit. Carrying it in the value kept every app out of the
  loop.
- **A new refactoring shows up in old tests.** That's the test doing its
  job. Read the new row before "fixing" the expectation.
