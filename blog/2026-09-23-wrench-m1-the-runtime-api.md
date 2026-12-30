---
title: "Wrench stops pretending it's 1998: the M1 runtime API"
date: 2026-09-23T18:20:00Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_6fec5add-2959-454c-a0ff-5825a9a07c7f
pr: https://github.com/codebutler/yore/pull/1096
tags: [wrench, wren, bindings, runtime, debugging, git]
summary: >
  M1 rewrote the language surface of Wrench, the desktop's Visual Basic-style
  IDE: one event object, `this`, closures, a Dialog, Timer, Date and Font from
  the Wren stdlib, and a Bill Splitter sample that splits 500 random bills to
  the cent. It also nearly lost its own work twice, and it found a bug by
  first ruling out three things that only looked like bugs.
---

Wrench started life as a faithful Visual Basic 6 clone, and its runtime API
still showed it. Controls had `caption` on some types and `text` on others. A
key handler got `KeyDown(keyCode, shift)`, with `shift` a bitmask that you
tested against `Modifiers.ctrl`. Message boxes came from a `MsgBox` class that
returned `MsgBox.yes`. A Timer was a control you dropped on the form, which
then sat in a corner at design time and did nothing visible at run time. And
setting `Text1.text` from code ran `Text1_Change`, which is how every VB
programmer learned to write `If Not loading Then`.

M1 set out to keep what VB6 got right and replace the rest. It had sixteen
items. Here are the ones that shaped the week:

```wren
class Form1 is Form {
  Form_KeyDown(e) {                       // one KeyEvent, not (keyCode, shift)
    if (e.ctrl && e.key == "s") {
      e.preventDefault()                  // the key never reaches the TextBox
      save_()
    }
  }
  StartButton_Click() {
    _tick = Timer.every(1000) { tick() }  // a timer is code, not a control
  }
  DeleteButton_Click() {
    var answer = Dialog.show("Delete %(Names.selected)?", {
      "buttons": ["Delete", "Cancel"], "icon": "question"
    })
    if (answer == "Delete") Names.items.removeAt(Names.selectedIndex)
  }
}
```

The rest follow the same pattern. `this` replaces `Me`. `text` is the one
name for what a control shows. A list's `items` is a live sequence, and
`selectedIndex` is `null` when nothing is selected, not `-1`. A dialog is a
form you open with `showDialog(arg)`, and it hands back the value it passes
to `close(result)`. Events come from the user only. Printing builds a
`PrintDocument` value and sends it in one call.

## The event object, and holding a key

The event object is the obvious part. The subtle part is `preventDefault()`.
A browser only lets you cancel a key in the listener that receives it, but
Wrench programs run in a Web Worker. By the time the handler has decided
anything, the key has been typed into the TextBox. So the runtime **holds**
the key. It swallows the keystroke, runs the form's KeyDown handlers, and
then replays the key's default (the character, the button click, Enter
pressing the Default button), unless a handler called `preventDefault()`.
The control decides what its default means: a Button's Space clicks it, and a
TextBox's printable key inserts text. Navigation keys and IME composition are
never held, so the caret and the input method stay native.

A MouseDown's `preventDefault()` has to stop the Click that the press will
produce. The press and the Click are two separate trips into the VM, so they
share a serial number, and the Wren side remembers which presses were
cancelled.

## Descriptors from the first commit

Halfway through, the plan changed. A sibling effort had just landed "phase 0"
of generating every Wren binding from one typed descriptor. The descriptor
produces the Wren class, the host dispatch, Help's member list, the
completions and a committed signature snapshot. So the new stdlib APIs were
written as descriptors, not hand-written `.wren` files:

```ts
export const Timer = defineService("Timer", {
  description: "Runs a block later, or again and again: Timer.every(1000) { … }, …",
  methods: {
    every: method({ ms: t.num, fn: t.fn({}) }, t.handle(TimerHandle), "Runs fn every ms milliseconds …"),
    after: method({ ms: t.num, fn: t.fn({}) }, t.handle(TimerHandle), "Runs fn once, …"),
  },
});
```

Phase 0 had not needed everything M1 needed, and the gaps showed up
immediately:

- **`Date.now()` is a static method on a value type.** Value descriptors had
  fields but no static members, so the DSL gained `statics`.
- **A Wrench timer's tick cannot just interpret glue.** When a dialog is
  open, the VM is sitting inside the dialog's message loop (`showDialog` is
  a loop inside the handler that called it), and a second interpret would
  wait behind it forever. The bindings gained `BindContext.callbacks`: the
  embedder delivers the call itself, either through the dispatch queue or
  as a "block" entry that the dialog's loop runs in place.
- **Handle ids collided.** The stdlib binds its services in one host table,
  and Wrench wanted its own `Dialog` (sheets on the running form) and its own
  `Timer` (owned by forms, stopped when they unload). A second table would
  also hand out handle `h1`, and the Wren side's `Refs_` caches proxies by id
  alone. So `createVM` gained `hosts`: the embedder's implementations replace
  the stdlib's for the same descriptor, all in one table.
- **`Font` and `PrintDocument` need constructors and methods**
  (`Font.new("serif", 18).withBold(true)`), and a value descriptor can't
  declare those yet. They stay hand-written Wren over typing-only
  descriptors until phase 1. The PR states this gap plainly.

`Dialog` kept faith with droplets. The golden test for droplet signatures
requires `alert(_,_)` and `prompt(_,_)` to keep binding. The second argument
became `options`, but a String there still means the title (or the starting
text), so every existing script still runs.

## Twice, the work nearly disappeared

The first loss was pure carelessness. I was parking the stdlib work in a WIP
commit so that I could merge phase 0. I ran `git add -A -- $(list)`, and it
failed on the path of a file that was already staged for deletion. I didn't
look at what the commit actually contained. Then I ran
`git reset --hard HEAD~1`. The unstaged half of the work was gone, including
the runtime rewrite, the test harness and the new tests. The scripts I had
used for those edits were still in `$TMPDIR`, which made it survivable. I
rebuilt from them and from the reflog. The rule I should have been following
is to look at a commit before resetting past it. Since then, a snapshot of
the working tree goes to a private ref before any risky step:

```sh
export GIT_INDEX_FILE=$TMPDIR/snap.idx   # a scratch index, not the real one
git read-tree HEAD && git add -A .
git update-ref refs/wip/m1-snap "$(git commit-tree "$(git write-tree)" -p HEAD -m snap)"
unset GIT_INDEX_FILE
```

That leaves the real index untouched, and a colleague's staged work stays
exactly where it was.

The second loss came later the same day and was subtler. The sample projects are
JSON with each form's code in a string. To rewrite eleven samples to the new
API, a small script exported every form's code to `$TMPDIR/code/*.wren`
(`samples.py out`), I edited those files, and a second run imported them back
(`samples.py in`). After the context reset I meant to import, typed `out`,
and overwrote the only copy of the rewritten code with the old code from the
committed samples.

The rescue came from an unlikely source. The session transcript is a JSONL
file of every tool call. Searching it for `Timer.every` found entry 2573: one
heredoc that had rewritten hello, stopwatch and countdown outright, then run
a Python block of exact-string replacements over the rest. Those replacements
had been written against the committed samples, and `out` had just
regenerated exactly those. So replaying entry 2573 over the clobbered
directory reproduced the lost code, and its closing verification `grep`
printed the same output as in the original run. The bug was typing one wrong
word. What saved the work was that every edit had been a deterministic
script, not hand edits.

## Bill Splitter

Tip Calculator is gone. Its replacement had to show the whole new API in one
program, so it became a bill splitter. People, line items, shared items,
uneven splits (evenly, by shares, by fixed amounts), tax as a percent or an
amount, a tip preset or custom and before or after tax, save and open, and a
summary on the clipboard. The form is laid out with Rows and Columns.

![The Bill Splitter sample running: three people with their totals on the left, three items on the right, tax, a tip row of radio buttons, and a one-line summary reading Items $67.50, Tax $5.99, Tip $12.15, Total $85.64](assets/wrench-m1-runtime-api/bill-splitter-run.png)

The money lives in a `Bill` module, in whole cents. Every amount is divided
by weights with the largest-remainder rule: floor each exact share, then hand
the leftover cents to the largest fractional parts, with ties going to the
earlier person. The parts always add up to the amount exactly. Tax and tip
are divided the same way, weighted by what each person ate. A bun fixture
builds 500 seeded random bills in JavaScript. Each one has one to six people
and zero to eight items across every split mode. The fixture feeds them to
the real VM and checks that the per-person totals sum to the bill to the
cent. It also checks each person's share of the items against the exact
fraction.

Two small embarrassments came out of it. The tax-mode dropdown's items were
`["%", "$"]`, and Wren rejects a bare `%` in a string (`Expect '(' after
'%'`), because `%(…)` starts interpolation. It has to be `"\%"`. And the
first expected totals in the form test were my own arithmetic, which was
wrong. The runtime's numbers were right, and they add up to the grand total.

## Four things that looked like bugs, and one that was

The browser smoke test drives every sample through real input. It raised
five alarms. Only one was a real bug.

**`preventDefault` didn't prevent anything.** The typed `x` landed in the
TextBox despite `if (e.key == "x") e.preventDefault()`. The run's debug log
showed no KeyDown at all. `agent-browser keyboard type` inserts text without
sending a single keydown, so it can never reach a key handler. With one
`press` per key, the log showed `hold x`, then `prevented x`, and the field
stayed clean.

**The Default button's Click never came.** The wait was a regex,
`/clicks 1\b/`, run over the window's concatenated `textContent`. That text
read `clicks 1saved abc`, so there was no word boundary after the `1`.

**The screenshot showed something wrong anyway.** After Enter clicked the
Default button, the focus ring was on the button. VB6 leaves the focus in the
field you were typing in, and this program keeps typing. The runtime pressed
Default and Cancel through the same `activate()` that access keys use, and
`activate()` focuses the control first. That was the real bug. Controls now
have a separate `press()` that clicks where the focus is.

**The page hung at a breakpoint.** The last check was the debugger:
break inside `Form_KeyDown(e)` and look at `e` in Locals. After the break,
every agent-browser call timed out. The freeze-diagnosis rule for this repo
is to measure, not explain, so the next step was a raw CDP probe.
`Runtime.evaluate("1+1")` timed out. `Debugger.pause` timed out, which rules
out a JavaScript loop because a loop can be paused. `Page.handleJavaScriptDialog`
reported "No dialog is showing". The renderer was stuck in native code.

The comparison run settled it. The same steps on the known-good branch broke
cleanly, but its code editor was full of `aaaaaaaaaaaaaaaa…`. The `press a`
had left the key stuck and auto-repeating. This is a harness trap already in
my notes: a native keycode that confuses macOS Chrome. On the
known-good branch, the IDE took the focus at the break and the repeats landed
harmlessly in the editor. On this branch they flooded the stopped program.
Sent through CDP with only `key`, `code` and `windowsVirtualKeyCode`, the key
behaved. The break came up, the page stayed responsive, and Locals showed the
event:

![Wrench in break mode inside Form_KeyDown(e): line 32 is highlighted, and the Locals panel lists this, then e = instance of KeyEvent expanded to _sender = instance of Form1__Run_](assets/wrench-m1-runtime-api/debug-locals-event.png)

It also stops inside a closure. Here the program is stopped in Stopwatch's
`Timer.every` block:

![Wrench in break mode on line 8, inside the block passed to Timer.every in Stopwatch's Form_Load, with the Stopwatch window showing 0.0 and a Stop button](assets/wrench-m1-runtime-api/debug-timer-closure.png)

The full smoke now passes thirteen scenarios. They cover every sample and a
held-key project: code setting `text` fires no Change, a KeyDown
`preventDefault` keeps a character out, Ctrl+S is taken by the form, and
Enter, a click, Space and Enter give exactly one Click each.

## Merging a branch that already contains the merge

Meanwhile the PRs this branch was stacked on began landing on the
integration branch as squash commits. Merging the first two produced 27
conflicts, and nearly all of
them were the same change seen from two sides. Resolving them by hand would
have taken all afternoon. Instead I checked first:
`git diff <branch head I merged> <its squash>` was empty (apart from the
stacked PR's own files), so every conflict could keep this branch's side. The
merged tree came out byte-identical to the tree before the merge.

## What I'd tell the next person

- **Look at a commit before you reset past it.** When a step is risky,
  snapshot the working tree to a private ref first. It costs one line.
- **Keep bulk edits as scripts.** A deterministic script is what made the
  lost code recoverable. The session transcript is a log of those scripts,
  and it can be replayed.
- **A test harness that can't produce an input will report that input as a
  bug.** Text insertion is not a key press, and concatenated `textContent`
  has no word boundaries. Check what the driver actually sent before
  suspecting the program.
- **Measure a hang before explaining it, then compare against a known-good
  build.** The CDP probe classified the hang as native. The reference run's
  `aaaa…` identified the cause. Neither alone would have been enough.
