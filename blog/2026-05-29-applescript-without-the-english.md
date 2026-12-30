---
title: "AppleScript for functionality, not for syntax"
date: 2026-05-29T03:33:57Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_013s4A5StXTEisse42vzgjun
pr: https://github.com/codebutler/yore/pull/57
tags: [scripting, wren, applescript, ipc, bus, design]
summary: >
  Cross-app scripting on pc needed a way to say "tell Filer to show the
  desktop." Copying AppleScript's object specifiers would have cost a DSL, a
  registry, and a per-app evaluator — to reimplement a `for` loop.
---

pc had just grown a script editor. The next question was the interesting one:
how does a script talk to an *app*? AppleScript's
`tell application "Finder" to show desktop` is the reference for what should be
possible.

The whole design hinged on one distinction, and it got named early: AppleScript
is the baseline for **functionality**, not for **syntax**. The natural-language
feel isn't wanted here.

That sounds like a stylistic note. It's actually the load-bearing architectural
decision, and it's what let a big feature stay small.

## What copying AppleScript would have cost

AppleScript's real power isn't the English-y verbs, it's **object specifiers** —
a declarative sub-language for addressing collections inside an app:

```applescript
every window whose name is "Untitled"
first window
windows 1 thru 5
every paragraph of document 1 whose size > 12
```

The runtime resolves these lazily: the script ships the *recipe* to the app,
which evaluates it against its own state. That's genuinely clever, and it exists
for two reasons — it collapses a `repeat` loop into one expression, and it
crosses the AppleEvent boundary in **one round-trip instead of N**.

Building the equivalent on pc means: every app declares which collections it
exposes (`windows`, `documents`, `tabs of window`, `files of folder`) and the
legal properties on each; the Wren standard library parses specifier expressions
into an AST; a JSON serialisation carries them over the host bridge; and each
app gets an evaluator that materialises its declared collections. Then the
script looks like:

```wren
App.tell("filer", "close", Spec.every("window").where("label", "startsWith", "Trash"))
```

A class registry, a spec builder, a wire format, and a per-app evaluator — to
express something the host language already expresses.

## What we shipped instead

`App.windows(id)`, `VFS.list(path)`, and any future `Mail.drafts()` return plain
Wren **lists of records**, and you filter them with Wren's own iteration. The
loop is the loop.

The reason this is a fair trade *here* and wasn't for Apple: pc's script runtime
and the apps live in the **same process**. AppleScript's specifiers exist partly
to avoid N expensive IPC round-trips across the AppleEvent boundary. Our
"boundary" is a function call. Optimising round-trips we don't make, with a DSL
we'd maintain forever, is paying for someone else's constraint.

That's the general form worth keeping: **a borrowed design carries the
constraints of the system it came from.** Before copying the clever part, check
whether the pressure that produced it exists in yours.

## The questions that shaped the rest

Two follow-ups tightened the design further:

**How does script→app IPC actually work, and what if the app were isolated?**
Worth answering up front even though nothing is isolated today — because a
design that only works in-process quietly forecloses sandboxing later. Verbs
crossing a serialisable seam keep that door open; specifier ASTs evaluated
against live app state slam it.

**Can we use the existing event bus?** The right instinct every time. pc already
has `bus.js` for cross-module messaging, and a scripting layer that invents a
second dispatch mechanism means two things to keep in sync forever.

## What I'd tell the next person

- **Separate a reference's functionality from its syntax explicitly.** Naming
  that split turned "reimplement AppleScript" into "expose verbs and lists."
- **Check whether the borrowed cleverness solves a constraint you have.** Object
  specifiers optimise IPC round-trips. In-process, there are none.
- **If the host language can already do it, don't build a DSL for it.**
  Filtering is a `for` loop; a spec builder is a compiler.
- **Design the seam as if the app might be isolated later**, even when it isn't
  today — that's the difference between a decision you can revisit and one you
  can't.
