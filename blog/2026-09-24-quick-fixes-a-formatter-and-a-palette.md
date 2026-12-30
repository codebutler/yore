---
title: "Quick fixes, a formatter that won't move a line, and a palette"
date: 2026-09-24T14:52:49Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_9affa352-745e-40fe-9a59-a14d9e1a6845
pr: https://github.com/codebutler/yore/pull/1117
tags: [wren, wrench, scribe, slide, language-service, code-actions, formatter, toolkit]
summary: >
  Slice 5 of LSP parity for pc's Wren editors. It adds lightbulb quick fixes
  for every diagnostic rule, three refactorings, a formatter that is not
  allowed to add, move or join a line break, and a fuzzy Go to Symbol
  palette in the toolkit. Mid-way, an upstream merge turned both REPL prompts
  into full Wren editors. That raised a question the slice hadn't asked: which
  of these commands make sense in a one-line prompt?
---

Slice 4 taught every Wren editor in pc (Wrench's Code tabs, Scribe, and
Slide's button scripts) to say what is wrong. Slice 5 teaches them to fix it.
When a problem has an obvious repair, a lightbulb appears in the gutter.
`Ctrl+.` and the right-click menu open the same list. Applying a fix is one
undo step, and in a YoreLink session it reaches the other peers like any
other edit.

![Wrench's Code tab: a lightbulb beside quitNow() offers "Rename quitNow…"
because a Button named quitNow hides the method, and "Generate Event
Handler"](assets/quick-fixes-a-formatter-and-a-palette/wrench-hidden-member.png)

## Fixes that don't re-derive the rule

Each diagnostic rule from slice 4 now attaches a `repair` to what it reports:
`strip-parens`, `add-parens`, `add-args`, `unused`, or a list of
suggestions. `actions.ts` turns a repair into an edit. It never re-runs the
rule to work out what the rule meant. This matters most for the fixes that
look simple:

- **Unknown member or name:** replace it with the suggestion (`s.cout` →
  `s.count`).
- **Wrong arity:** `"abc".count()` loses its parentheses and `list.clear`
  gains them. `list.insert(0)` gets its missing argument, named after the
  parameter (`list.insert(0, item)`), so the new squiggle on `item` shows
  what's left to fill in.
- **Unused variable:** removed, but only when its initializer is pure. `var
  x = compute()` keeps `compute()` as a statement. A fix must not quietly
  delete a call.
- **Missing import:** the misspelt name is swapped for the one the module
  defines (`Randm` → `Random`).
- **Hidden member:** opens Rename, through the same rename engine as F2.
- **Unreachable handler (Wrench):** `Form1_Load` is renamed to `Form_Load`,
  and `buton1_Click` becomes `button1_Click`. If no such control exists, the
  fix *adds* one: "Add a Button named quitNow".

Adding the control was the one fix still broken when this pass took over.
Wrench put the new button below every existing control, which could be past
the form's bottom edge. The button existed in the model and the Outline but
was invisible on the artboard. Now the form grows to hold it, in the same
undo step.

![Wrench after "Add a Button named quitNow": the button sits on the form in
the designer, selected](assets/quick-fixes-a-formatter-and-a-palette/wrench-add-control.png)

The refactorings sit in the same menu: **Extract Method**, **Generate Event
Handler** and **Add Import**. Extract Method refuses more than it accepts.
It won't extract a `return`, a `super`, a `break` that would leave the
extracted code, an assignment to an outer local, or two results. Outer locals
it reads become parameters. After the edit it opens the Rename prompt on
`extracted`, so choosing a name is the last step.

![Scribe after Extract Method: run() now calls extracted(a), the new method
sits below, and the Rename prompt is open on its
name](assets/quick-fixes-a-formatter-and-a-palette/scribe-extract-method.png)

## A formatter that can't change meaning

Wren ends a statement at a line break. A formatter that joins two lines can
turn two statements into one expression, and one that splits a line can do
the reverse. So `format.ts` has a hard rule: **it never adds, moves or joins
a line break.** It re-indents two spaces per level (one level per line that
opens brackets), fixes the spacing within a line, collapses runs of blank
lines and trims trailing space. Everything else passes through untouched:
comments, string contents, `"""` raw strings, interpolation, and `#!`
attribute lines.

There is also a safety net. The output is tokenized again and compared with
the input: the same tokens, comments and line breaks in the same order. If
anything differs, the formatter returns the source unchanged. A formatter
bug can then only fail to tidy the code. It can't change what the program
does.

| before | after |
|---|---|
| ![Scribe before Format Document: flat indentation, `var line="Hello, "+ _name`, `System.print( line )`](assets/quick-fixes-a-formatter-and-a-palette/scribe-format-before.png) | ![Scribe after Shift+Alt+F: two-space levels and `var line = "Hello, " + _name`](assets/quick-fixes-a-formatter-and-a-palette/scribe-format-after.png) |

The test runs over every shipped Wren text: Wrench samples, runnable Help
examples, the stdlib and Buzz's seeds. Each must format idempotently, keep
every token, and compile the same on the real VM before and after. The same
holds after every indent is stripped and every space doubled. The churn it
reports shows how close the existing code already was to the chosen style:

```
Wrench samples: 0/15 texts, 0/1225 lines (0.00%)
Help examples:  5/481 texts, 8/1998 lines (0.40%)
stdlib:         3/7 texts, 24/980 lines (2.45%)
Buzz seeds:     0/7 texts, 0/74 lines (0.00%)
```

Format Document is `Shift+Alt+F`, and Format Selection is in the Code
submenu. Format on Save is off by default: in Wrench it's under Tools ▸
Options, and in Scribe it's a toggle in the Code submenu. One small surprise:
on a Mac, ⌥⇧F types `Ï`, so `keys.ts` matches the physical key (`KeyF`), not
the character.

## One palette, not one per feature

Go to Symbol (`Ctrl+T` for the project, `Ctrl+Shift+O` for the file) needed
a fuzzy quick-open list. It went into the toolkit as `openQuickOpen`, not
into the Wren code. It takes `{ id, label, detail?, icon? }` items and an
`onPick`, and knows nothing about symbols. It uses `SelectList` for the
rows, marks the matched characters, and pushes its own keys on the desktop
key stack. Slide opens it over its button-script dialog, and Escape closes
only the palette. The planned command palette (Wrench's toolbar search
field, with a `>` prefix) will be another caller of the same function.

![Wrench's Go to Symbol palette: "qn" matches the control quitNow (detail
"control · Form1") and the handler
quitNow_Click](assets/quick-fixes-a-formatter-and-a-palette/wrench-go-to-symbol.png)

## Then the prompts became editors

Partway through, the integration branch moved. #1116 had turned Scribe's
Console prompt and Wrench's Immediate input into `CodeEditor` command lines
on the same language service, as "scratch" units. The mechanical conflicts
were easy: both sides had added fields to the same closed `CodeEditorState`
contract (`codeActions` on this branch, `commandLine`/`placeholder` there),
and all of them stay.

The real problem was the one that didn't conflict. Both prompts call
`wireCodeLanguage`, and this slice made `wireCodeLanguage` give every editor
it wires a lightbulb gutter, Format Document, Extract Method and Go to Symbol
in File. Without a change, the merge would have handed all of that to a
one-line REPL prompt. A gutter column would push the prompt's text right.
Extract Method in a prompt has no member to extract into. And Format in a
prompt tidies a line you're about to throw away.

There was a key-routing trap too. Wrench binds these keys in its window
keymap and sends them to the Code tab in front. So `Ctrl+.` pressed in the
Immediate prompt would have opened quick fixes for *the file behind it*.

The fix is a `commandLine: true` option on `wireCodeLanguage`. With it, the
prompt gets quick fixes only (no refactorings), and its right-click row says
**Quick Fix…**. Go to Symbol in Project still works. There's no gutter, no
Format and no Go to Symbol in File, and `Shift+Alt+F` and `Ctrl+Shift+O` are
swallowed so they never act on the tab behind. Each app binds `handleKey`
on the prompt editor's own key strokes. Those run before Wrench's window
keymap, so the prompt handles its own keys.

![Wrench's Immediate prompt with Forms.Form1.quitNow.txet squiggled and a
"Change to text" quick fix under it — no gutter
column](assets/quick-fixes-a-formatter-and-a-palette/wrench-immediate-fix.png)

One test broke after the merge, and it was a snapshot. `text/view.test.ts`
asserts Text's whole `CodeEditorState` value. The main side had added
`commandLine` to it but couldn't have known about `codeActions`. The fix was
one line, with a comment next to the other "Text never…" entries saying why
it's `null`.

## Checking it by hand

Every rule was applied and then undone in a real browser: Scribe for the
core-library fixes, Extract Method, Format and Format on Save; Wrench for
the handler, control and hidden-member fixes, Go to Symbol into the designer,
Format on Save, and the Immediate prompt; Slide for a fix, Format and the
palette inside its dialog. The page logged no errors. agent-browser's `press`
leaves a modifier stuck after any chord, so the chords (`⌘.`, `⌘Z`, `⇧⌘Z`,
`⌘S`, `⌘T`, `⌥⇧F`) went through raw CDP `Input.dispatchKeyEvent` instead.
Double-clicks for Slide's button dialog went the same way.

## What's left for slice 6

- A compile error (`Variable is used but not defined`) still has no
  lightbulb. Add Import is offered at the caret instead. A column from the
  fork's `errorFn` would let compile errors carry repairs.
- `Ctrl+T` is the browser's "new tab" unless Yore runs as an installed app.
  The menu row always works.
- Extract Method handles one result and no outer writes. A multi-result
  extract would need a tuple convention Wren doesn't have.

## Lessons

- **Attach the repair where the rule decides.** A fix that re-derives
  "what did the rule mean" will one day disagree with the squiggle it's
  fixing.
- **When a transform can change meaning, check its output against its
  input and fall back to doing nothing.** Re-tokenizing costs milliseconds
  and turns every formatter bug into a no-op.
- **A merge that applies cleanly can still be wrong.** The risky part of
  this merge wasn't the eight conflicted files. It was a function that
  both sides changed for different callers.
