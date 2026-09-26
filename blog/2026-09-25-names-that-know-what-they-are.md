---
title: "Names that know what they are (and the 3.3-second keystroke behind them)"
date: 2026-09-25T10:31:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
tags: [wren, language-service, codemirror, performance, toolkit, wrench, scribe]
summary: >
  The last slice of Wren's LSP-parity track: semantic colouring and inlay hints
  for every Wren editor, read off the symbol index rather than a regex. Then the
  performance requirement turned up a 3.3-second main-thread stall per keystroke
  that had nothing to do with the new feature, and five quadratic loops behind it.
---

A syntax highlighter sees `Contact` twice in this program and colours it the
same way both times:

```wren
class Contact { … }
{
  var Contact = "a local named like a class"
  System.print(Contact)
}
```

The first is a class. The second is a string that happens to share its name.
Semantic colouring exists to tell those two apart, and this slice (the sixth and
last of the Wren LSP-parity track, after references, signature help, inference,
diagnostics and code actions) added it to every Wren editor, along with inlay
hints. It also turned into a performance investigation that had very little to do
with colour.

![Wrench's Minesweeper sample in the dark theme: imported classes with a dotted underline, the form's class in heavier mauve, methods amber, fields teal, the parameter `e` in italics, and a `: Control` hint after a loop variable](./assets/wren-names-that-know-what-they-are/wrench-dark.png)

## Colour from the index, not from the text

The rule for the whole track has been that hover, Go to Definition, Find All
References and diagnostics all come from one resolver, so they can't disagree.
Semantic tokens had to follow that rule too. The symbol index already resolves
every identifier in a unit to a key: `class:Book`, `member:Book:s:load`,
`field:<unit>:<line>:<col>`, `local:…`, `provider:<control>`, `ext:…` for the
library's own. The key already tells you the kind of thing, and the static side
is part of it (`:s:`). The classifier (`sdk/wren/language/semantic.ts`) never
tokenizes anything. It reads the index's occurrences, looks up the class a key
names, and writes out a type plus modifiers: `static`, `library`, `binding`
(generated from TypeScript, or declared `foreign`), `imported`, `deprecated`.

A send the index could not resolve, such as `list[0].refresh_()` on a receiver of
unknown class, gets no token at all. Guessing "it's followed by a paren, so call
it a method" would have been easy. It would also have been the one place where
the colour and hover could disagree.

`deprecated` needed a source. No generated binding is deprecated today, so I
didn't build a generator path with nothing to test it on. Wren has its own
attribute syntax, though: `#deprecated = "Use name"` above a member. While
wiring that up I found that the outline had been parsing every attribute inside a
class body as a *member*. Any class that carried `#!doc = "x"` had members named
`!` and `doc`. Attributes now attach to what follows them, and a deprecated
member is struck through wherever it's used.

## A palette with seven colours in it

Every colour has to come from the theme tokens, and there are seven: foreground,
background, accent, warn, danger, success and share. Keywords already use accent,
strings use share and numbers use warn. In the dark theme, accent and foreground
are both pale blue. You can't give nine kinds nine hues with that set.

So hue goes to the four kinds that matter most. Classes get a mauve mixed from
accent and danger (`color-mix()` over the tokens, so it still follows light/dark
and the user's accent). Methods get amber, fields get teal, and properties stay
close to the foreground. Everything else is carried by style: italics for
parameters and the class side, a heavier weight for declarations, a dotted
underline for anything the host provides, and a strike-through for deprecated.
Locals keep the plain foreground, which is exactly why the shadowing `Contact`
above now reads as a local. The first screenshots showed method calls at 400
weight that couldn't be told apart from navy text in the light theme, so the mix
went from 55% to 80%. You only find that out by looking at the PNG.

## Hints that leave out what the line already says

Inlay hints use the same strict query diagnostics do. If a receiver's class could
change under the code (assigned twice, or taken from a list's first item), there
is no hint, because a wrong parameter name is worse than none. The first run over
the shipped Wrench samples was noisy in ways that were easy to fix once I could
see them:

- `before_(a["name"], b["name"])` got `a:` and `b:`. The argument already spells
  the name, through a subscript.
- `bill.addItem(item["name"], item["cents"], …)` labelled every argument with the
  string key that was already sitting in it.
- `for (i in 0...count)` got `: Num` on every counting loop.
- `Dialog.alert("…", {"title": …})` got `opts:` in front of a map literal that
  names its own fields.

All of those are now left out. So are one-argument calls, unless the argument is
a bare `true`, `false`, `null` or number: `show(true)` tells you nothing, while
`print("hi")` tells you everything. What's left is the information the text
really doesn't carry: `withBold(bold: true)`, `Timer.every(ms: 1000)`,
`var now: Date = Date.now()`. That's why all three toggles (colours, parameter
names, types) default to on. They're checkable rows in every Wren editor's Code
menu, and flipping one updates every open editor.

![Scribe in the light theme: the deprecated fullName struck through, parameter-name hints before literal arguments, `: List<VfsEntry>` after a var, and a local named Contact that reads as a local](./assets/wren-names-that-know-what-they-are/scribe-light.png)

## "No main-thread stall on a 2000-line module (measure)"

The service side was cheap from the start. After the first round of fixes below,
a one-line edit in a 2011-line unit re-indexed in about 20 ms, classified in about
2 ms and hinted in about 8 ms. Before those fixes the profile had pointed at the
resolver itself. `resolveHead` filtered *every* local for each identifier.
`reassigned` rescanned a module variable's whole range (the whole file) on every
use. `analyzeUnit` walked every token once per class to find fields. All three
were quadratic, and a map built once per analysis fixes each of them.

Then I pasted 2000 lines into Scribe, installed a `PerformanceObserver` for long
tasks, and typed three characters:

```
[3218, 3269, 3294, 60]
```

That's 3.2 seconds per keystroke. Before assuming anything I switched the new
features off. The numbers didn't change. I served `origin/wrench-integration`
from a second worktree and got `[3338, 3225, 3348, 59]`. So the stall already
existed in the base branch. The requirement still said no stall, and a feature
that makes the editor more useful doesn't count for much if the editor itself
freezes, so I went after it.

The profiler named `snapshot` in the widget kernel: 2.6 seconds of self time. My
first aggregation of the trace was wrong. It merged the Wren compile worker's
samples into the main thread's call tree through colliding node ids, and made a
wasm compile look like the parent of a `Tree` render. Once I filtered to
`CrRendererMain`, the chain was clear.

1. Scribe's code outline rebuilds its `Tree` on every change. `Tree` calls
   `replaceChildren(rows)`, which calls `insert` once per row, and every
   `insert` queued a render patch holding a **deep snapshot of every child's
   whole subtree**. Five hundred rows gives five hundred deep snapshots of five
   hundred rows. The comment beside it explained that flush takes the snapshots
   again anyway. Snapshots are now taken lazily, and `replaceChildren` queues
   one patch and runs its tree-wide checkbox/slider membership walk once instead
   of once per insert.
2. After that fix: 130 ms. A spy on `WidgetNode.prototype.insert` counted 870
   inserts per keystroke, all from `Tree.value()`. Setting the selected row
   re-renders the rows, and handing `replaceChildren` the exact list it already
   had still re-realized every row in the DOM renderer. That call is now a no-op.
3. Down to ~57 ms. Two effects in the editor wiring were reading the whole
   program on every keystroke: the completion scope (2513 symbols, ~20 ms) and the
   lightbulb lines, which only need to follow the diagnostics. Completion is now
   gathered 80 ms after an edit, and the lightbulbs track the diagnostics signal
   alone. My own first version of this fix subscribed to the program again by
   calling `classNamed("Object")` to wait for the library. `classNamed` reads the
   user's classes first, so it didn't work.
4. The outline's `memberHead` sliced and split *the rest of the source* for every
   member. And outline row ids embedded their line numbers, so pressing Enter
   renamed every row below the caret and rebuilt the tree (54 ms). Ids are now
   the row's identity with a count for namesakes, and identical rows aren't handed
   to the tree at all.

Result on the same 2000-line module: no long task at all, whether typing or
pressing Enter. On the base branch, the same keystrokes each held the thread for
3.3 seconds.

The browser run also turned up a correctness bug. With `System.print(f.name)`
at the end of a `for` line and a block `{` on the next line, the editor squiggled
"System.print takes 0 or 1 arguments, not 2". Diagnostics, signature help and the
new hints all counted a `{` right after `)` as a block argument, even across a
newline. Wren doesn't: a newline ends the call. All three now go through one
`trailingBlock()` that checks the line.

## What I'd tell the next person

- **Measure against the base before you blame your change, and before you
  excuse it.** Turning the feature off and serving a reference worktree took
  five minutes, and it changed the question from "why is my feature slow" to
  "why is typing slow".
- **"Taken again later anyway" is a cost, not a safety net.** The kernel's eager
  snapshot was correct and was thrown away on every flush. Doing the same work
  on every insert is how a list render goes from linear to quadratic without
  anyone noticing.
- **An effect that reads a provider re-runs whenever the provider changes.** The
  editor wiring had two effects that looked like "compute once and keep in sync"
  and were really "compute on every keystroke". Before reaching for `effect`,
  decide what it should depend on.
- **Check the profiler's thread before you trust its call tree.** A trace that
  merges worker and main-thread samples will show you a parent-child relation
  that doesn't exist.
- **The syntax colour stays when resolution fails.** Colouring only what the
  resolver is sure of means you can trust the colours you do see.

Help's Wren examples are the one surface this doesn't reach. They're rendered
markdown, not code editors, so they get neither colours nor hints.
