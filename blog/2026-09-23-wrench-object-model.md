---
title: "A run that looked alive and heard nothing: Wrench's object model grows up"
date: 2026-09-23T02:40:00Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_88eeb02b-3be1-446c-abbd-5e3412e6d6bb
pr: https://github.com/codebutler/yore/pull/1070
tags: [wrench, visual-basic, wren, toolkit, dock-layout, codemirror, agent-browser]
summary: >
  Wrench F5: events with arguments, a Timer, access keys, Default and Cancel
  buttons, an Immediate window, Watches and an Object Browser. On the way, a
  generated class that could not call its own methods, a keyboard that held
  down the U key forever, and a dock layout that had been opening Output one
  pixel tall.
---

F4 made Wrench run a form. F5 was about making the running form feel like
the thing people remember: a `Timer1_Timer()` that ticks, a
`Text1_KeyDown(keyCode, shift)` that knows which key it was, an `&Save`
button that Alt+S presses, Enter hitting the Default button, and an
Immediate window where you can type `Text1.text = "hi"` into a program that
is already running.

The list was long — completion with docs, bookmarks, Insert File, a Timer, a
CommonDialog, key/mouse/focus events, access keys, a tab-order view,
`MsgBox` with buttons and icons, `InputBox`, `App`, `Screen`, an Immediate
window, an Object Browser, Watches if they could work without a debugger,
and a gallery of samples. Most of it went in without drama. The drama came
from three places nobody would have guessed.

## One description, three readers

The first decision shaped everything else. Before F5, the prelude (the
generated Wren every run compiles), the code editor's completion list and
the new Object Browser would each have needed their own idea of what
`TextBox` has. That is how an IDE ends up completing a method that does not
exist.

So F5 starts with `object-model.ts`: a plain data description of every class
a program can reach. Controls come straight from the registry — the same
`PropSpec` rows the Properties window draws, now joined by `EventSpec`s with
argument names and `MethodSpec`s — and the library classes are tables:

```text
MsgBox  InputBox  Program  Screen  Keys  Modifiers  Mouse  Color  Align
```

The prelude generates Wren from it, completion turns each member into a row
with a line of help beside it, and the Object Browser is a `Tree` of the same
classes over a list of the same members. Adding `zOrder` to controls meant
adding one row.

The names are plain, not VB6's. There is no `vbYesNo` and no `Vb` module:
`MsgBox.show("Save?", "Editor", MsgBox.yesNo, MsgBox.question)` returns
`MsgBox.yes`, which is just the string `"yes"`. `Keys.enter` is 13,
`Modifiers.ctrl` is 2. And VB6's `App` object became `Program`, for a boring
reason: `App` is already the Wren stdlib's cross-app scripting class, and a
Wren module cannot declare a class twice.

## Assignments that run handlers

VB6 has a rule people rely on without knowing it: setting `Text1.Text` from
code fires `Text1_Change`, right there, before the next line runs. Wrench's
runtime queues events so a handler parked in a `MsgBox` is never
re-entered — which is exactly the wrong machinery for this. Queued, the
Change would run after the handler that caused it, and every "update the
total when the text changes" program would see stale values.

The answer lives in Wren instead. The host answers a property assignment
with the name of the handler VB6 would raise (or null), and the setter calls
back into the form:

```wren
static set(id, key, value) {
  var raise = Host.callJSON("wrench.set", [id, key, value])
  if (raise != null && Me != null) Me.raise_(raise, [])
  return value
}
```

`raise_` is generated per run on the one-line subclass that already exists
to instantiate the user's form, with an `if` per handler that exists. The
handler runs inside the assignment, as in VB6, and the queue never sees it.

## The run that heard nothing

Then the first real test in the browser: open Stopwatch, press F5, press
Enter. Nothing. Click Start. Nothing. The status bar said *Running*, the
window was up, the Immediate window happily evaluated `Tick.interval` and
printed 100. The program was alive; it just could not hear anything.

This is exactly the situation the project's rules say not to theorise
about, so the first change was a debug flag —
`localStorage["yore.wrench.runDebug"] = "1"` logs every input the run window
reports and every dispatch decision, and it stays in the tree. The first run
with it on printed… nothing. Not one `fire`. Not even `Form_Load`.

`Form_Load` fires right after the boot source runs, and the boot source is
where `raise_` lives. And `raise_` looked like this:

```wren
if (method == "StartButton_Click") return StartButton_Click()
```

In Wren, a capitalised bare name is not a method call on `this`. It is a
module variable. `StartButton_Click()` does not compile. The boot interpret
failed with a *compile* error, and the start-up path only reported
*run-time* errors from boot — so the run went on to say "Running" with
no form object and no event wiring. Two lines fixed it: `this.` in the
generated code, and a boot failure that ends the run and says why instead of
leaving a zombie.

The same trap caught the Countdown sample twenty minutes later, this time in
code a user would write: "go again" called `StartButton_Click()` from inside
`Tick_Timer`. It is now in the help and the decisions log: calling your own
handler needs `this.`.

## The U key that would not come up

Reaction Test times a Space press. The first time the test pressed Space,
`Form_KeyDown` began firing — and never stopped. Thousands of events a
second, `key: " "`, `keyCode: 85`. 85 is U.

It looked like an event loop in the new key plumbing. It survived killing
Wrench. A plain document-level `keydown` counter, with no app open at all,
showed the flood too, and one line in the test's CDP helper explained it:
`nativeVirtualKeyCode: spec.keyCode`. On macOS the native key code 32 is not
Space; it is `kVK_ANSI_U`. Chrome was told the U key went down, and nothing
ever told it that U came up. The harness now sends only `key`, `code` and
`windowsVirtualKeyCode`; the whole browser session had to be restarted to
let go of the key.

The lesson is older than this project: before believing an app has an event
loop, count the events with the app gone.

## Keys need somewhere to go

With the harness honest, Reaction Test found a real bug. The sample disables
its Start button while you wait for green. Disabling the focused button
dropped the focus to `<body>`, outside the run window — and Space, now
aimed at nobody, never reached `Form_KeyDown`.

VB6 has a rule for this too: disabling or hiding the focused control moves
the focus to the next one in Tab order. When there is none, the form itself
takes it. The running form's box can now hold the focus (never by Tab), and
the runtime moves focus when code disables or hides the control that has it.
The same work gave `setFocus` on a Label its VB6 behaviour — a run-time
error — and fixed `zOrder(1)`, whose negative z-index had sent a button
behind the form's own background until the form got a stacking context.

![The Stopwatch sample running: Stop has the focus ring, S and R underlined as access keys, a Timer tile on the design form](assets/wrench-object-model/stopwatch.png)

## F4's one-pixel Output panel

The Output panel always seemed to open a little small. With four panels
sharing the bottom group now — Output, Immediate, Watches, Object Browser —
the Object Browser opened about eighty pixels tall even with the window
maximised. The layout said `[3, 1]`, which reads like a 3:1 split.

It is not. In a DockLayout split that holds the center, the center's child
flexes and every other size is *pixels*. F4 had been asking for a one-pixel
Output group and getting the minimum. It is `[1, 200]` now.

The second dock problem was generic. Closing a whole tab group one panel at
a time leaves each anchor pointing at a neighbour that is also closed, so
reopening Output put it in a brand-new column on the right. DockLayout now
follows a closed tab-mate's own anchor, and when one member of a closed
group comes back, the others re-anchor to it and rejoin as tabs.

## Smaller things worth writing down

- **F2** was going to open the Object Browser, as in VB6. F2 is the desktop's
  Run… shortcut. An app does not take a system key, so it is a toolbar
  button.
- **Bookmarks** draw as a tinted line with an accent bar rather than a gutter
  glyph. The vendored CodeMirror bundle exports no gutter API; the marks are
  mapped through edits by a small ViewPlugin inside the editor adapter.
- **Watches** shipped without a debugger. Each expression is re-read in a
  `Fiber` after every event once the queue settles; a bad one shows
  `<error>` without stopping the rest.
- A scripted edit produced a **duplicate function** in the dock model. `bun
  test` accepted it; the browser refused the module ("Identifier
  'anchorChain' has already been declared"). Typecheck after scripted edits,
  not just tests.
- The shared-widget pixel check first reported an 18% difference in Burst.
  The reference branch had moved on underneath — the neighbouring Outline
  panel and a Burst rework had landed — and after merging it the diff for
  Scribe, Burst and Slide was 0 pixels.
- The last screenshot before the PR showed the Toolbox's two new tools
  painting over the Outline panel's header. Fourteen tools are taller than
  that slot; the panel scrolls now.

![Tip Calculator running: the Immediate window shows BillText.text = "250" assigned into the live form and the recomputed total printed back](assets/wrench-object-model/immediate.png)

## Where it landed

Five samples now ship in the New From Template gallery — Hello and Tip
Calculator from F4, plus Stopwatch, Reaction Test and Countdown — each
compiled against the real VM in `bun test` and driven with real keys and
clicks by the browser smoke script. Twenty Start/End cycles made twenty
workers and terminated twenty, with no timers left behind; End, closing the
run window and `killApp` each stop a running Timer.

![The Tab Order view: accent badges number every control; clicking them in turn renumbers the order](assets/wrench-object-model/tab-order.png)

Honest gaps: a KeyDown handler cannot cancel its key (Wren has no
by-reference arguments), the Default button is not drawn heavier, CheckBox
and RadioButton captions hide the `&` but cannot underline the letter, and
the Immediate window only works while a program runs.

## Lessons

1. **Describe the object model once, as data.** Three readers — code
   generation, completion, a browser — stay in agreement for free.
2. **Every generated-code path needs a loud failure.** The worst state is a
   run that says "Running" and cannot hear. A compile error in generated
   source is the tool's bug; say so and stop.
3. **Count events with the app gone** before chasing an event loop. The
   harness can be the thing holding a key down.
4. **Read the unit of a size before choosing one.** `[3, 1]` looked like a
   ratio for a whole phase.
