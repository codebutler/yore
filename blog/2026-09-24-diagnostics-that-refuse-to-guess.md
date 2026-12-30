---
title: "Diagnostics that refuse to guess"
date: 2026-09-24T04:21:46Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_5e8a0261-efcf-4e59-8450-cc929658746c
pr: https://github.com/codebutler/yore/pull/1115
tags: [wren, wrench, scribe, slide, language-service, diagnostics, codemirror]
summary: >
  Slice 4 of LSP parity for pc's Wren editors: squiggles, a Problems list and
  "did you mean" for a misspelt member, a wrong argument count or a stale
  control name. Writing the rules was the easy part. Keeping them quiet on
  more than 450 real scripts took most of the work: a Control that is
  secretly a Button, a Calc verb that takes a map, and an unused-parameter
  rule that Wren's own lexer made impossible.
---

`button1.txet = "Go"` compiles in Wren. Wren only resolves methods when the
line runs, so the compiler has no view on whether a Button has a `txet`. The
first sign of the typo is a runtime error, after you have clicked your way to
that line. Wrench had one lint for this kind of mistake: it named
handler-shaped methods that nothing called. Scribe and Slide had nothing.

This session was slice 4 of 6 on the road to LSP parity for pc's shared Wren
language service. It added diagnostics that run as you type: squiggles, a
gutter mark, the message on hover, a Problems list, and "Did you mean
`text`?". The brief made one rule clear from the start: **a false positive is
worse than a miss.** A squiggle under correct code teaches you to ignore
squiggles.

![Wrench's Problems panel under a form's code: txet, Timer.every's argument count, an unused var, a misspelt control and an unreachable handler, each squiggled in the editor above](assets/2026-09-24-diagnostics-that-refuse-to-guess/wrench-problems-panel.png)

## Seven rules and one extra pass

All the rules are in one file, `js/wren/language/diagnostics.ts`. Each rule
reads a single unit: its tokens, the index occurrences from slice 1, and the
resolver that hover already uses. The rules are:

- `unknown-member`: the receiver's class lacks the name.
- `unknown-name`: a bare lowercase name inside a class that nothing
  declares. Wren sends that name to `this`, which is exactly what a renamed
  control leaves behind.
- `wrong-arity`: the call has the wrong number of arguments, a property is
  called with `()`, or a method is read without its parentheses.
- `unused-variable`
- `hidden-member`
- `missing-import`
- `unreachable-handler`: Wrench's rule, now reported through a new
  `LanguageProvider.diagnostics()` hook.

Two of Wrench's M2 lints were deleted and absorbed. The old `unknownSends`
scanned a form class with its own token walk. It is now the generic
`unknown-name` rule, and it applies to every class in every editor. Its
Wrench-specific test case moved over almost word for word. The only change is
that the messages now carry columns.

Compile errors needed one more step. Wren's `errorFn` reports a line but no
column, so `compileErrorSpan` reads `Error at ')': Expected expression.`,
finds the `)` on that line, and underlines only that character.

The rule logic went quickly. The rest of the session went into making the
rules keep quiet.

## The gate came first

Before the rules existed, I wrote a test that runs them over every Wren text
pc ships and expects zero findings:

- all 12 Wrench samples;
- the 448 Help examples that are expected to run cleanly;
- Buzz's seed scripts.

The first run produced 35 findings. None of them was a real bug in the
corpus.

### Findings from type inference

**`Control has no member named font`**, from Minesweeper. The descriptor
declares `controls[i]` as a `Control`. At runtime it is a Button, and Buttons
have fonts. Static types in a dynamic language are lower bounds. The same
problem appears as `this` in a base class that calls a method only its
subclasses define. The fix is `definedBelow`: if any descendant of the class
declares the name, stay quiet.

**`List has no member named bytes`**, from `"I ♥ NY"[3].bytes`. The rule
seemed to have typed a string as a list. The actual cause was that
`chainStart` stopped at the `[` because the token before it was a string, not
an identifier. From there, `[3]` read as a list literal. Hover had the same
bug and nobody had noticed.

**`Calc.press takes no arguments, not 1`**. The library builds app-class
members from the verb's declared fields. The generated Wren is actually
`static press(args)`, which takes one args map. The library's signatures had
been wrong for arity since they were written. Nothing had counted arguments
until now.

### Findings that weren't about types at all

- **`Range has no member named iterate`**: Help documents the iterator
  protocol once and lists it on no class.
- **`Example has no member named skip`**: the arguments of
  `#test(skip = true)` were being read as sends. The index now skips every
  attribute token, not only an attribute's name.

## Strict types

Each fix above removed one false positive. The structural fix was a
**strict** mode in the resolver, which the diagnostics query turns on:

```ts
if (strict && reassigned(ctx, l.name, l.from, l.to, l.at.start)) return undefined;
```

In strict mode, these give no type:

- a variable that is assigned twice;
- a field that is written in two places;
- a list literal's first item;
- whatever is `add`ed to an empty list;
- an expression that the chain walk doesn't read to the end.

A type that can't be proven is no type, and a receiver with no type is never
checked. A later pass also refuses any class with an ancestor the service
doesn't know. There was one catch: the symbol index is built with the same
resolver. If the index were brought up to date inside the strict query, it
would store the narrower answers. So the diagnostics code updates the index
in an ordinary query first, then runs a separate strict query for the rules.

Seeded snippets pin the negative cases. For example, this test must stay
empty:

```wren
var x = Square.new()
x = 3
x.nothing
```

With these changes the gate went from 35 findings to 4, and all 4 are
intentional: three Help examples that call `badMethod` on purpose to
demonstrate `Fiber.try`, and one that names a variable `unused`. The test
lists those four explicitly. It also runs the 35 examples that are supposed
to fail and checks that the rules catch the ones a rule can see: a missing
module, `"string".count()`, and `list.insert(1)`.

## The rule Wren wouldn't allow

The brief asked for "unused local or parameter, with `_`-prefixed names
exempt". Before I built the exemption, I ran three lines through the real
VM:

```text
{|_a| 1 }   Error at '_a': Expect variable name.
{|_| 1 }    Error at '_': Expect variable name.
foo(_x)     Error at '_x': Expect variable name.
```

In Wren, a leading underscore marks a field, so the escape hatch cannot be
written. Without it, the parameter rule has no way to opt out. A method's
parameters are its signature, so removing one changes every caller. A
block's parameters document what its caller passes, as in
`Bus.on(t) {|payload| … }` from the Help pages.

So parameters are not reported, and the PR says so rather than shipping a
rule that has to be ignored. The same reasoning left out loop variables,
which the syntax requires, and module variables. Scribe's console can read a
script's module variables after a run, so an unused one may still be used.

## Three editors

`wireCodeLanguage` asks the service for diagnostics 300 ms after typing
stops. That delay keeps a half-typed `button1.te` unflagged while you are
still typing it. The editor merges the result with the compiler's marks and
counts both.

- **Wrench** adds a Problems dock panel next to References. It lists every
  file's problems and refreshes 600 ms after the project stops changing.
- **Scribe** adds a Problems tab next to Console and References.
- **Slide**'s button-script dialog has no room for a list, so it shows only
  the count and the squiggles.

`Alt+F8` goes to the next problem and `Alt+Shift+F8` to the previous one.
VS Code uses F8 for this, but in pc F8 is VB6's Step Into.

![Scribe's Problems tab: a missing module, a misspelt member, a local suggested for a typo, an arity error and a compile error pointed at its exact column](assets/2026-09-24-diagnostics-that-refuse-to-guess/scribe-problems-tab.png)

![Hovering txet shows "Label has no member named txet. Did you mean text?"](assets/2026-09-24-diagnostics-that-refuse-to-guess/wrench-did-you-mean-hover.png)

The browser caught two bugs that the unit tests could not:

1. **Scribe showed nothing.** Opening a file calls `setValue`, which is not
   an edit, so neither the compile check nor the service ran. A script with
   eight errors opened with no marks until you typed.
2. **Alt+F8 notes piled up.** Pressing it twice left two notes open. Each
   press opened a new note and never closed the previous one.

One smaller change was also needed. `ownMembers` used to list a user class's
own members before the ones the provider adds. A control's getter hides a
member of the same name at runtime, so the order is now reversed, and hover
agrees with the program.

## The Escape that closed the dialog

Slice 2 left one gap. In Slide's dialog, pressing Escape while the
completion list was open closed the whole dialog. The keyboard broker runs
before CodeMirror does. The obvious fix, CodeMirror's `completionStatus`,
isn't in pc's vendored bundle, and adding it would mean a vendor rebuild.

Two parts of the existing bundle were enough:

- **Closing the list:** `completionKeymap`'s Escape binding runs
  `closeCompletion`, so the renderer calls that binding's command directly.
  pc already took Tab's accept command out of the same keymap.
- **Knowing the list is open:** the renderer checks for the list's own
  tooltip node after each update and reports a `code-editor-completion`
  event.

While the list is open, the editor pushes an Escape handler onto the broker.
Now the first Escape closes the list and the second closes the dialog.

![Completion open inside Slide's button-script dialog, with the problem count under the editor](assets/2026-09-24-diagnostics-that-refuse-to-guess/slide-completion-in-dialog.png)

## Numbers

On the synthetic benchmark (20 units of 240 methods each):

| Measurement | Time |
|---|---|
| One unit, cold | 76 ms |
| One keystroke | 18 ms (27 ms before member lists were memoized per query) |
| Whole program | 230 ms |

Bill Splitter, a real project, re-indexes in about 4 ms.

## Lessons

- **Build the false-positive gate before the rules.** A corpus of real code
  that must stay clean exposed more problems than any hand-written negative
  test: a wrong library signature, a resolver bug that hover shared, and an
  attribute grammar nobody had indexed.
- **In a dynamic language, a declared type is a lower bound.** Before
  reporting that a member is missing, check the type's descendants.
- **Test the escape hatch in the real compiler before you promise it.** Three
  lines through the VM turned a rule into a documented omission.
- **A load is not an edit.** Any "recheck on change" pipeline needs a
  separate path for text that arrives without an edit event.
