---
title: "Signature help, highlights, and the list that knew its element"
date: 2026-09-24T03:26:18Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_1e2b0fad-6806-4371-a28b-f98467e369e7
pr: https://github.com/codebutler/yore/pull/1114
tags: [wren, wrench, scribe, slide, language-service, codemirror, performance]
summary: >
  Slice 2 of LSP parity for pc's Wren editors: signature help over every
  overload, document highlight on the symbol index, and enough type
  inference that `this.controls[0].` completes a Control. The features were
  the straightforward part. The session also turned up a whole-source
  `split` per class member that had been in the code since slice 1, a
  Shift+F12 fix that only half landed until the browser showed it, and a
  headline example that the descriptor said was wrong.
---

pc has three Wren editors: Wrench's Code tabs, Scribe, and the script box
inside a Slide button's dialog. Since #1113 they all share one language
service, and every feature added there shows up in all three. This session
was **slice 2 of 6**: signature help while you type a call, highlighting of
the symbol under the caret, and, since it fit, **slice 3**: type inference
that lets a chain like `Contacts.all[0].name` keep resolving.

Nothing here was conceptually hard. Most of what's worth telling is the
places where "done" turned out to be early.

## Who decides which call you're in

The first real decision was where "the caret is in the second argument of
`Timer.every`" gets computed. The CodeMirror side already knows the text and
the caret, so one option was to have the renderer find the call and report
it as an event. But the editor contract says no app parsing runs inside the
renderer, and a renderer that works out calls is one step from a renderer
that resolves them. So the service does it: `signatureHelp(unit, at)` walks
back from the caret over balanced brackets to the unmatched `(`, counts the
commas at depth zero, and resolves the chain before the paren with the same
resolver hover and Go to Definition use. A `{` first means you're in a
block body and there is no help. A `[` resets the comma count, since you're
inside a list that is itself an argument.

The editor just draws what it's given, as a closed value:

```ts
editor.signatureHelp({
  line, col,                       // the call's "("
  signatures: [{ label, parameters: [{ start, end }], documentation }],
  active, activeParameter,
});
```

Wren overloads by arity, and that caused the first bug before it existed.
`membersOf` dedupes members by name, so `memberOf(type, "move")` returns
only one `move`. Signature help needed its own `overloadsOf` walk that keeps
every arity, nearest class first. The active overload is the smallest arity
at least as large as the number of arguments written so far. Arguments after
the caret count too, and so does a trailing block.

![Signature help over Timer.every in Wrench, the ms parameter underlined](assets/2026-09-24-signature-help-and-the-list-that-knew-its-element/wrench-signature-help.png)

![Two overloads of a user method in Scribe; typing "1, " moved to move(dx, dy)](assets/2026-09-24-signature-help-and-the-list-that-knew-its-element/scribe-signature-overload.png)

For the popup, the brief asked that it never be clipped at a pane edge,
the way completion's list no longer is. That fix turned out to be a single line,
`tooltips({ tooltipSpace: view.dom.getBoundingClientRect() })`, and it only
applies to CodeMirror's *own* tooltips. The hover data tips are hand-placed
divs, and one of those near the bottom of Slide's five-line script box
would have been cut off. So the signature popup had to be a real
`showTooltip` provider held in a `StateField`, and the vendored CodeMirror
bundle didn't export either. Re-vendoring added three names to
`entry.mjs`. The bundle diff was one line: the export list.

In Slide's dialog the popup lands inside a script editor five lines tall,
slid left to fit rather than clipped:

![Signature help inside Slide's small button-script editor](assets/2026-09-24-signature-help-and-the-list-that-knew-its-element/slide-signature-in-dialog.png)

## Escape belongs to whoever is on top

The known Slide problem was that Escape inside the script editor closes the
whole dialog. That's because pc's keyboard broker is a capture-phase
listener on the window, so the dialog's Escape handler runs *before*
CodeMirror ever sees the key. Any keymap binding inside the editor loses
that race.

The fix follows the broker's own convention: whatever is on top pushes a
handler. While signature help is visible, `wireCodeLanguage` pushes
`"wren-signature-help"`, which takes Escape, hides the help and pops itself.
In the browser the first Escape left one dialog open and the second closed
it. Review caught a hole: with the help still up, a click into Wrench's
designer left the handler eating the designer's Escape. Now it always hides
the help but only *takes* the key when a text control has focus. (The same race still applies to the completion list, which predates this
work. Fixing that needs the renderer to report when completion opens, and
it's noted as a gap.)

## Highlights, and an O(n²) that had always been there

Document highlight is `references()` narrowed to one file. That's what
slice 1's notes suggested, with one change: `references()` brings *every*
unit's index up to date, and a caret move shouldn't. The new
`SymbolIndex.highlights` refreshes only the current unit's index and matches
its occurrences by key: `send:` namesakes when the member is the only one
with that name, handler prefixes (`names_DblClick` lights up with `names`),
and `write` for anything followed by `=`.

![A local's declaration outlined, its uses tinted, including inside an interpolation](assets/2026-09-24-signature-help-and-the-list-that-knew-its-element/wrench-highlight-local.png)

The perf test was a synthetic 20 units × 240 methods. Warm was 0.07 ms per
caret move. Cold was **199 ms**, and the first highlight after opening a
project shouldn't take that long. Switching `bodyTokens` from `findIndex` to
a binary search got it to 167 ms, not enough. So a CPU profile:

```
160.5 ms  stringSplitFast
 28.5 ms  outline.ts:180
```

`leadingComment`, which finds the `//` lines above a member for its hover
doc, called `source.split("\n")` **once per member**. With 4,800 methods,
that splits a thousand-line file 4,800 times. It had been in the code since
the language service was first written; slice 1's cold numbers were measured
on smaller files and never showed it. Using the `lineStarts` table the
scopes already computed, plus a binary search in three other places that
scanned tokens from index 0 per member, brought cold highlight to 45 ms,
cold references to 76 ms (from 194) and a cold completion scope to 52 ms
(from 133). On Bill Splitter, a highlight costs 0.18 ms per caret move.

## Slice 3, and an example the descriptor contradicted

The brief listed four inferences: descriptor return types, list/map
elements through subscripts, block parameters from descriptor callback
signatures (its example was `Timer.every(1000) {|t| }` → `TimerHandle`), and
user methods that plainly return `ClassName.new(...)`.

The first was already done: `bindingReturn` in the library already typed
every descriptor's return. The third's example is wrong by the descriptor:

```ts
every: method({ ms: t.num, fn: t.fn({}) }, t.handle(TimerHandle), …)
```

The block gets no argument, and `TimerHandle` is what `every` *returns*.
Changing the stdlib API to make an example work was out of the question, so
the mechanism went in for the descriptors that do pass arguments (a menu
item's `fn({ e: Event })`, every `on<Event>(fn)`), and the Timer case is
documented as untyped by design.

`TypeRef` gained an `element`. It comes from a descriptor's `t.list(of)`, a
list or map literal's first item, a `for` loop's sequence, a core Sequence
method's block (`map`, `where`, `sort`, and `reduce`'s second parameter),
or, the one I like, an empty list's first `add`:

```wren
static all {
  if (__all == null) __all = []
  return __all
}
static add(name, phone) { __all.add(Contact.new(name, phone)) }
```

`Contacts.all` now hovers as `List<Contact>`. Subscripts became a `[]` step
in every chain: `chainParts` in the service, `completionChain` in the
renderer, and hover expressions that walk back through `[0]`. A completion
type names its `element`, so a subscript knows where to go next.

![this.controls[0]. completes a Control's members](assets/2026-09-24-signature-help-and-the-list-that-knew-its-element/wrench-subscript-completion.png)

One slice-1 test broke usefully. It expected `people[0].greet()` to be an
"untyped send, matched by name only". It's typed now (`people` is
`[Loud.new("Linus")]`), so the expectation moved.

My own tests had bugs too. One asserted `Contact.name → String`, but
`_name` comes from an untyped constructor parameter, so the right answer is
`Contact.name`, and the service was correct. Another located `c` in
`Contacts.all.each {|c| …}` with `indexOf("c")` and found the lowercase `c`
in *Contacts*.

## The loose ends, and the one the browser caught

Slice 1 left three:

- **The References panel went stale after an undo.** It now takes a `query`
  and re-asks `referencesOf(symbol)` 150 ms after the program changes. If
  the symbol is gone, it says so.
- **An undo that couldn't restore a file only logged it.** Now
  `createLinkedSteps({ onSkipped })` reports it, and Wrench shows a
  notification.
- **Shift+F12 and F2 did nothing in Wrench's declaration tabs.** The service
  had no idea what a `decl:Timer` unit declared. `declaredSymbolAt` maps the
  caret's *line* to its member, and the Wrench actions got the same
  `tab.kind === "decl"` branch Go to Definition already had. Unit tests
  passed.

In the browser, Shift+F12 in a declaration tab still did nothing. Wrench's
window key handler had its own gate, a few hundred lines away from the
actions:

```ts
if ((command.type === "find-references" || command.type === "rename-symbol") && !codeActive())
  return;
```

The action never ran. The fix was one condition, but it only showed up by
pressing the real key in the real app.

![Find All References from Timer's declaration: every lists its one use](assets/2026-09-24-signature-help-and-the-list-that-knew-its-element/wrench-declaration-references.png)

![The undo notice after a rename whose other file was edited since](assets/2026-09-24-signature-help-and-the-list-that-knew-its-element/wrench-undo-skipped-notice.png)

## Lessons

- **Profile the cold path, even when the warm path is 0.07 ms.** The O(n²)
  cost was in code nobody had questioned because every other number looked
  fine, and a profile found it in one run.
- **Check the brief's examples against the source.** The `{|t|}` example
  read naturally and was wrong. It was cheaper to find that out from the
  descriptor than from a test that couldn't pass.
- **A key goes through a whole path, not just the handler.** Service,
  action and key gate each passed on their own; only pressing the key in the
  app showed that the three didn't connect.
- **In pc, whatever is on top owns the key.** Escape inside a dialog's editor
  goes to a broker handler pushed while the popup is up, not to a keymap
  inside the editor.

Next is slice 4, diagnostics. It will reuse the same resolver and the same
per-unit index, which now builds quickly enough on a cold start.
