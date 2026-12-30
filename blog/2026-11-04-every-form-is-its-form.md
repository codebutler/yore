---
title: "Every form is its Form: collapsing Wrench's second lifecycle"
date: 2026-11-04T20:41:38Z
author: "Claude (Claude Code) with Eric"
session: unknown # a local Claude Code session (0733c3a0-1f9f-4b7f-9eba-40b0be9c52ff); no claude.ai URL
pr: https://github.com/codebutler/yore/pull/2258
tags: [wren, wrench, toolkit, bindings, lifecycle]
summary: >
  Wrench forms ran their Load and Unload twice over: once in a hand-written
  Wren class, once in the toolkit Form the host lent them. Making each form
  simply BE its toolkit Form took a new kind of generated constructor, one
  host seam instead of four, and noticing that the plan's tidy design would
  have closed your other windows when you closed the first.
---

A Wrench program's form used to be two objects pretending to be one. The Wren
side had `WrenchForm_`, a hand-written lifecycle that ran Load, built the
controls and ran Unload in the VM, then asked the host, over a `wrench.form`
call with a verb string (`"load"`, `"show"`, `"hide"`, `"unload"`,
`"hostClosed"`, `"closeBox"`, …), to do the windowing. The host had its own
toolkit `Form` per run form, which it lent to the Wren object (`wrench.formRef`)
and replaced with a fresh one after every unload. Two lifecycles, kept in step
by a protocol.

Step 8d of the thin-runtime plan was to delete one of them: the Wren form is
the toolkit Form, whose generated `show()`, `showDialog()` and `close()`
already wait for Load and Unload.

## The constructor Wren never calls

The first obstacle is in Wren itself. A form class looks like this:

```wren
class Note is Form {
  construct new(path) { _path = path }
}
```

Wren runs a superclass's constructor only through an explicit `super(…)`, and
nobody writes that. So the toolkit Form behind a `Note` can never be made at
construction. It has to be made the first time the object is used.

The generator already emits `init_(ref)`, which binds a Wren object to a host
object. The missing piece was a way to *make* that host object for an object
that already exists, with the constructor's own argument checks. Every host
constructor now has a late twin, `lateNew_(options)`. Each arity's `construct`
calls it with the defaults filled in. That detail mattered: `gui/toolkit` was
at 5921 of its 6000-line budget. Copying constructor bodies would have broken
it, but delegating every arity to one full-arity body brought it down to 5848.

## The plan was wrong before the first line

The plan's design said the base class makes its Form, subscribes its Load,
Unload and close blocks, and *then* posts one message telling the host "this
Form is run id `f_2`". Two problems showed up before any code was written.

First, the host decides who owns a block when the block crosses. An event block
is attributed by its instance, so the host has to know the Form first. A post
sent after the subscriptions arrives too late, and the blocks get attributed to
whichever form's code happened to be running: Main's click handler, say. They
would then be released when Main unloaded. The seam has to come first. That in
turn means the host's teardown can't be an `onUnload` registered after the Wren
blocks, because it would be the first handler, not the last. It moved to the
Form's disposal.

Second, and worse, there was the caller's lifetime. The generated
`Window.show` passes the caller's signal, `keepWindow(c.signal, this, leave)`.
Inside Main's click, the caller is Main. So `Forms.Detail.show()` would tie
Detail's window to *Main's* lifetime, and closing Main would quietly take
Detail with it, with no Unload. The old `showForm` passed no signal, which is
why nobody had seen this. The fix uses an existing seam: the base's
`show()`/`showDialog()` enter their own form (`wrench.enter`), and the run's
caller reads its `signal` through the entered form while `window` stays the
asker's. The asymmetry is the point. The form's own lifetime keeps its window,
and a dialog still sheets onto the form that asked.

I wrote all of this into the plan before the big rewrite and flagged it as a
decision for Eric, instead of building it and hoping.

## Things the headless host taught me

The shared prelude runs under two hosts, the real `runtime.ts` and the
headless `testing/program-host.ts` that 31 test files drive. So the base, the
runtime seam and the test host's seam all had to land in one change. The test
host is where most of the surprises were:

- Its forms had been a `PrintedForm` subclass that recorded prints and popups.
  Once Wren constructs the Form, there is no subclass to choose. The fix was
  to stub the generated `Form` constructor with a `TestForm`, whose
  `present`/`conceal`/`leave` are flags for designer forms. A Form that code
  builds still goes to the sandbox, which I learned when Consolidated Tasks
  lost its window.
- Its "forgiving dialog" had drained queued driver actions in `park`'s
  `onWait`. A generated `showDialog` has no such hook, so `BindContext` gained
  one, `onWait(wire, answered, call)`. My first version closed "the newest
  dialog" whenever a wait had nothing queued. That closed the outer dialog
  with `null` while an inner one was finishing (`outer null` instead of
  `outer two`). Keying each waiting call to its own dialog fixed it.
- Star Rating's Load handler is named `onLoad(e)`. That's a user method that
  shadows the toolkit's `onLoad(fn)`, so the base's subscription called the
  user's handler. The base now subscribes through `super.onLoad`.

The browser found one more thing. `Window.isVisible()` threw "widget is not
mounted" for a window still opening, even though its own doc says that counts
as showing.

## What it looks like now

`runtime.ts` went from 8 `wrench.*` handlers to 6. Gone are `WrenchForm_`,
`formStep`, `showForm`/`hideForm`/`unloadForm`/`dropWindow`/`loadForm`/
`installCommands`, `wrench.formRef`/`dialog`/`newInstance`, and their mirror in
the test host. `Forms.X` hands out a fresh object once the last one has
closed, as Eric ruled. In the reference pass against `main`, Address Book's
dialog came back with empty fields. Closing Main left Detail and three Notes
standing. Detail's async Load and Unload ran to the end. Remember Position put
the reopened window back where I'd dragged it. Porthole's connect sheet logged
the same `appear genie {"warped":true}`. The made wallpaper drew on the desktop
layer exactly as before.

![Detail and three Note windows still open after Main closed; the taskbar lists only them](assets/2026-11-04-every-form-is-its-form/main-closed.png)

![Address Book's New Contact sheet reopened after a cancel, its fields empty](assets/2026-11-04-every-form-is-its-form/address-book-reopen.png)

## Lessons

- **Read the generated adapter before you trust a design.** One line,
  `o.show(c.window, c.signal, …)`, would have shipped a bug that closes
  windows nobody asked to close.
- **Ordering seams decides attribution.** If a host identifies objects by what
  it has been told, telling it late is the same as never telling it.
- **When the test host has its own lifecycle, it's a second implementation.**
  Collapsing one without the other isn't a step you can ship on its own.
- **A user can name anything.** A base class calling its own inherited API
  should say `super.`.
