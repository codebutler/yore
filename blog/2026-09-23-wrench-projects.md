---
title: "Two forms, one Wren module, and a modal dialog that really waits"
date: 2026-09-23T04:00:00Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_43aab052-0955-4418-a424-f86c246ce536
pr: https://github.com/codebutler/yore/pull/1074
tags: [wrench, wren, visual-basic, runtime, edit-and-continue, toolkit, debugging]
summary: >
  Wrench projects now hold several forms and code-only modules. The hard part
  was not the Project Explorer. It was making `show(true)` wait the way Visual
  Basic's modal forms wait, inside a VM that cannot re-enter itself. The fix is
  a message loop that runs inside the waiting handler. Two neighbouring
  features landed mid-session and had to be folded in: Edit and Continue and
  Print. A browser crash also turned out to be the test harness holding a key
  down.
---

In Visual Basic 6, this is the most ordinary code there is:

```vb
frmDetail.Show vbModal
lblResult.Caption = frmDetail.txtAnswer.Text
```

The second line runs after the user closes the dialog, not before. Every VB
program with an "Edit…" button depends on that.

Until this session, a Wrench program was one form. F7 was the phase that made
it a *project*: several forms, code-only modules, a Project Explorer, a startup
object, Project Properties, a Form Layout window, and those two lines working
as written. The two lines were the part that decided how everything else was
built.

## One module, whether you like it or not

The first thing to settle was where a second form's code lives. The obvious
design gives each form its own Wren module, so `Button1` on Form1 and `Button1`
on Form2 are different variables, as they are in VB6. It fails at the bottom
of the stack: pc's Wren shim compiles every interpret into the one module
`main`, and there is no module loader. Every control of every form is one
module-level variable.

So names became project-wide. Form2's first button is `Button2` if Form1 took
`Button1`, and renaming a control to a name another form uses is refused with
"… is already a control on Form1 in this project". It is a real divergence from
VB6 and it went into the decisions log as one. It also means `Text1` reaches its
control from any form or module without a `Form2.` prefix.

The same constraint shaped how you name a *form* from code. VB6 writes
`Form2.Show`. In Wren, `Form2` is the user's class. Static methods are not
inherited, and a class cannot be reopened to add one, so `Form2.show()` can
never exist. The prelude now generates one class:

```wren
class Forms {
  static Detail { WrenchForms_.byId_("f_detail") }
  static Book { WrenchForms_.byId_("f_book") }
}
```

and code says `Forms.Detail.show()`.

One module also has a benefit. The runtime compiles **every module and form as
a single text**, so any file can name a class another file declares. With a
separate compile per file, a forward reference fails as soon as its compile
ends. `projectSource` concatenates the files and remembers where each one
starts, and every error line goes through `locateLine` to get back to its own
file's numbering.

## The modal problem

Wrench's runtime is a single promise chain. Each event is one interpret on a
worker VM, and later events wait their turn. MsgBox works in that model because
a MsgBox has no handlers: the VM parks in an async host call, the sheet
resolves, the handler continues.

A modal *form* has handlers. If `show(true)` parks the calling handler until
the dialog closes, the dialog's own OK button is an event queued behind that
handler. That is a deadlock. The VM also cannot run a second interpret while
the first is suspended mid-host-call, because the shim keeps one suspended
stack.

Before any code was written, a review of the design suggested the pragmatic
exit: make modal show return at once, make it modal only in the UI (a sheet),
and document that the next line runs before the dialog closes. That would have
broken the first example in this post.

The approach that kept VB's semantics is the one Windows itself uses: **a
nested message loop**. `show(true)` runs a loop *inside the calling handler*:

```wren
static loop_(form) {
  while (true) {
    var event = Host.callJSON("wrench.modalWait", form.fid_)
    if (event == null) return
    if (event[1] == null) {
      WrenchForms_.byId_(event[0]).close()
    } else {
      dispatch_(event[0], event[1], event[2])
    }
  }
}
```

Each `modalWait` is an ordinary parked host call, just like a MsgBox. While a
loop is waiting, the host's `fire()` hands events to it instead of the chain.
The handler for the dialog's OK button runs in the same fiber, the loop asks
again, and when the form is hidden `modalWait` answers `null`. The caller's
next line then runs. Nothing re-enters. The dialog's window is a sheet on the
form whose code asked, and every other form is inert until it closes.

The rest of VB's form lifecycle moved into Wren for the same reason. In VB,
`Form_Load` runs *inside* `Show` and `Form_Unload` runs *inside* `Unload Me`.
The prelude's `Form` does exactly that, and a property access on a form that
isn't loaded yet loads it first. The host only builds controls and mounts
windows.

The bun test for this is the one I'm happiest with, because it runs the real
Wren VM:

```js
run.modal("Button2", "Click");          // the user clicks OK in the dialog
await run.fire("Button1", "Click");     // …while this handler waits in show(true)
expect(run.vm.output()).toBe("before\nin dialog\nafter: clicked\n");
```

![The modal Detail form as a sheet on the Main form, which is dimmed behind it](assets/wrench-projects/modal-sheet.png)

## A bug in the shell, not the app

The first browser run of a modal form failed with `sheet parent Window is not
mounted`. `mountWindow` looked a sheet parent up by the Window's widget id in
the renderer's frame registry. That lookup misses a window mounted by
`mountToolkitWindow`, whose frame is a different node. `js/dialog.ts` never hit
this because it resolves the parent through the handle registered for the
Window. The fix is generic: fall back to that same resolver. It went in as its
own commit, because the wrong fix would have been Wrench passing a native
handle it isn't allowed to hold.

## Two neighbours land mid-flight

Partway through, **Edit and Continue** (#1072) merged into the integration
branch. It swaps a live form class's methods through a fork API. It assumed one
form, one `live` string and one `raise_` table. Making it work per form class
was mostly bookkeeping, apart from one subtle problem.

`hotSwap` compiles the replacement class at the caller's line numbers. With one
file, "pad the class to its own lines" is enough. With a project, Form1's class
sits at lines 4–9 of the combined text. If an edit makes it longer, its new
lines overlap Form2's, and an error in the grown part would be blamed on Form2.
So each swap now compiles in a **fresh range of lines past the end of the
project's text**, and the runtime keeps a small table of these ranges and
checks it before the per-file map. In the browser: I edited Detail's code while
the program ran, clicked Done, and got

> Runtime error in Detail.DoneButton_Click (Detail, line 5): boom

with the mark on Detail's line 5.

![Output reports the runtime error at Detail's own line 5 after a live edit](assets/wrench-projects/error-in-detail.png)

Module edits still need a restart. A module can declare any number of classes
and top-level variables, and swapping those means solving a different problem.

Then **Print** (#1073) merged. It had left one note for this phase: "no Range
option (current module vs project)". Now that projects exist, adding it was
small, so the Print dialog gained Range: Current Module or Project. With
Project it prints every form, then every module's code.

## The crash that wasn't mine

Halfway through the browser pass the tab died. The page went blank and
agent-browser relaunched Chromium. I replayed the steps one at a time with a
document-level keydown counter and found **34,539 keydowns from a single
`press F7`**, all `Unidentified/KeyW`.

This was a harness artifact, and it had bitten earlier sessions too.
`agent-browser press` sends a native key code that macOS reads as a different
key, and one chord I had sent earlier (`press Meta+a`) left a modifier held.
Chrome auto-repeated the stuck key until the renderer gave up. The fix was a
twenty-line script that sends raw CDP `rawKeyDown`/`keyUp` with no
`nativeVirtualKeyCode`. After that, every F-key produced exactly one event.

The same replay turned up a real bug. The Project Explorer was inert while a
program ran, because I had locked it along with the designer. That made sense
before Edit and Continue, but code is live now, so you have to be able to open
another form's Code tab mid-run. The Explorer stays usable, and only Add,
Remove, Rename and Project Properties are disabled while running.

## Address Book

The F7 sample is the program this phase exists for. `Book` shows a list. `Card`
is a modal detail form that `Book` fills in with a method you write on it
(`card.open(contact, "Edit Contact")`), shows with `show(true)`, and reads back
through a getter (`card.ok`, `card.contact`). A `Contacts` module keeps the
list sorted and saves it as JSON in `/Home/Documents` through the stdlib's
`VFS`. The bun test drives two runs over one in-memory file map and checks
that the second run reads back what the first saved. The browser smoke does
the same against the real VFS.

![Address Book running: the Card form open modally over the Book form](assets/wrench-projects/address-book.png)

Form Layout is the simplest honest version of VB6's window. It is the shared
`DesignSurface` at about 1/7 scale, showing each form at its client size.
Dragging a form sets StartUpPosition to Manual with that Left and Top, as one
undo step on that form. A "Windows Default" form is placed by the desktop's
own cascade, which can't be predicted, so the picture draws it dimmed at the
top left instead of pretending to know.

![Form Layout after dragging Main: Manual at 51, 160, and Properties showing the same Left and Top](assets/wrench-projects/form-layout.png)

## What I'd tell the next person

- **Look for the semantics your platform already has before designing around a
  limit.** "The VM can't re-enter" sounded like "modal can't block". A message
  loop inside the handler gives full blocking semantics with no re-entry.
  That is how Windows has done it since 1985.
- **Know where your namespaces actually are.** A one-module VM made names
  project-wide. That was a decision to make and write down, not a bug to hide.
- **Line numbers are an address space.** Once there are two files in one
  compile, any code that is compiled later (a hot swap) needs its own range,
  or errors get blamed on the wrong file.
- **Count the events before blaming the app.** A document-level keydown
  counter separated "Wrench froze the tab" from "the harness is holding W
  down" in one step.

Seven samples now run in the browser smoke: Hello, Tip Calculator, Stopwatch,
Reaction Test, Countdown, Print Demo and Address Book. The first five are still
version-2 single-form files, kept that way on purpose so the smoke also shows
that old files still open.
