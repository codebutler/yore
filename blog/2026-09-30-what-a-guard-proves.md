---
title: "What a guard proves"
date: 2026-09-30T21:20:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1299
tags: [wren, types, language-service, diagnostics]
summary: >
  T8a gives the Wren editor its first real type checks: a possibly-null
  warning and a type-mismatch warning. What makes them bearable is
  narrowing, which reads the guards the code already writes. The first
  corpus run produced two dozen false findings, and also caught a
  substitution bug that had been in the type model since T4.
---

A type checker is judged by its false alarms. A warning the user can't
act on teaches them to ignore the whole margin, so this slice started from
one rule the service already had: a false positive is worse than a miss.

## Narrowing first

Wren has no nullable sign. A value that may be null is `Contact or Null`,
and the shipped samples almost always guard before they use one:

```wren
var c = Contact.find(name)
if (c == null) return
System.print(c.name)    // a Contact here
```

`possibly-null` would be noise without narrowing, so narrowing came first,
as a small pure module. It doesn't build a control-flow graph. It reads the
tokens once and records regions of the source where one name is narrowed:

- the rest of a block after `if (x == null) return`;
- the body of an `if (x != null)`;
- the far side of `x != null && …`, and the other branch of a conditional.

An assignment inside a region ends it. The table is built once per parse,
and each use of a local looks itself up by name and offset. It is applied
after the local's cached type, because the cache holds one answer per
declaration and narrowing gives a different answer at each use.

![Scribe: after the guard, hovering path reads path as String](assets/2026-09-30-what-a-guard-proves/narrowed.png)

## The corpus answers back

The gate for any new diagnostic is the corpus: every Wrench sample, every
Help example and every Buzz seed script must come out clean, apart from
examples that show a mistake on purpose. The first run of the two new rules
failed it in instructive ways.

- **`possibly-null` fired on `Any`.** A type that "may be null" includes
  Any, which says nothing at all. The rule now requires an explicit
  `or Null`.
- **Countdown's guard wasn't recognized.** It reads
  `if (seconds == null || seconds < 1) { Dialog.show(…) \n return }`. Two
  shapes were missing: an `||` after the null test, and a body whose
  `return` is on its own line. Both are sound narrowing, so the guard
  reader learned them rather than the rule being weakened.
- **About twenty mismatches came from literals.** `"round"` passed to
  `"butt" or "round" or "square"` was checked as a String, because a
  literal token's type is its class. A lone literal token is now checked as
  that literal. A String variable passed to the same parameter can't be
  settled either way, so it isn't reported.
- **`or Null` values passed along.** In Standard mode that is
  `possibly-null`'s concern, not a mismatch.

## The one that was a real bug

After those fixes, one finding remained on two samples:

```
A Signal(of List(of Todo)) does not fit each's items,
which is a Signal(of List(of T)) or …
```

That should fit, because `T` is `each`'s own type parameter. The cause
was in `instantiate`, a type-model function from T4. It fills in a
generic class's missing arguments, and it also substituted the class's
own parameters into the arguments that were given. `Signal`'s parameter is
named `T`. So `Signal(of List(of T))`, with `T` belonging to the method,
became `Signal(of List(of List(of T)))`: a textbook variable capture. It
had been harmless until something compared the two sides. The fix
substitutes only the defaults, and a test pins it.

![Scribe: an info mark on path.count before the guard, a warning on a String assigned to a Num, nothing after the guard](assets/2026-09-30-what-a-guard-proves/checks.png)

## T8b: how much to check

Every Wren editor now has Code ▸ Type Checking, with Standard, Strict and
Off. Scribe and Slide share one desktop setting. A Wrench project keeps
its own, written only when it isn't Standard. Strict turns the mismatch
into an error, raises possibly-null to a warning, and reports what has no
type at all: a method's parameter, a field, a public result. Off turns
the type rules off and leaves completion and hover as they are.

![Code ▸ Type Checking: Standard, Strict, Off](assets/2026-09-30-what-a-guard-proves/levels.png)

The last new rule, `not-callable`, reports a block that declares more
parameters than it will be called with. It turned up a real bug straight
away: a Wrench test fixture passing `{|n, m| … }` to `each`, which calls
its block with one value, so it fails when it runs. Its first version had
a bug of its own. It counted every name between the bars, so
`|n as Num or Null, i|` looked like a block of six parameters. It now
reads the first name after each top-level comma.

![Strict: the untyped result, the possibly-null warning, the mismatch as an error](assets/2026-09-30-what-a-guard-proves/strict.png)

## Lessons

- **Ship narrowing with the null check, or don't ship the null check.**
  The design said so. The corpus confirmed it within one run.
- **When the gate fails, first ask whether the reader or the rule is
  wrong.** Two of the four groups of false findings were narrowing
  missing a shape the code really uses, and the right fix was to teach
  it.
- **The first comparison finds old bugs.** `instantiate` had been wrong
  since it was written. Nothing had ever compared its output to a type
  that shared a parameter name.
