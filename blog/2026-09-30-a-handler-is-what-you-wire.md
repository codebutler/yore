---
title: "A handler is what you wire"
date: 2026-09-30T06:20:38Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1258
tags: [wrench, wren, types, language-service, runtime]
summary: >
  Wrench used to run `button1_Click` because of its name, and typed its `e`
  the same way. Now an event runs only the method the project file wires it
  to, and a handler's parameter says what it is: `addContact(e as
  PressSample(of Button))`. Twenty-two samples, a runtime, an editor and
  seventy tests had to stop reading names.
---

Until this change, the most important thing about a Wrench method was its
name. `helloButton_Click` ran when `helloButton` was clicked because of the
underscore in the middle. The editor knew `e` in `personName_KeyDown(e)` was a
KeySample the same way: it matched the method's name against a list of
controls and events. Rename the control and Wrench quietly renamed the
methods, and a misspelt one got a warning of its own ("No control named
Buton1 on Form1; this method never runs").

The [type annotations design](2026-09-29-a-type-you-can-read.md) settled two
things that made this go. One of Eric's rulings was *no magic naming*:
handlers are wired explicitly by the designer, and a method's name carries no
meaning to the runtime or the editor. Another was that Wrench writes each
handler's stub with the type of its parameter spelled out. This slice, T3, is
where both land, and where form handlers finally complete `e.` from something
you can read.

## Three layers, one field

The wiring already existed for shared handlers: a control's `handlers:` map
in the project file (`Click: digitClick`), and a menu item's `handler:`. What
changes is that it is now the *only* route.

- **The runtime.** `routeOf` lost its fallback. It used to look up the
  designer's pick and, failing that, a method named `<control>_<Event>`. Now:

  ```ts
  const method = (from ? from.spec.handlers : f.form.handlers)?.[event];
  if (method === undefined || !f.handlers.has(method)) return null;
  ```

  The form had no wiring of its own, so it gained a `handlers:` map
  (`Load: formLoad`). Load and Unload were raised by literal name in the
  prelude (`form.raise_("Form_Load", [arg])`). They now ask the host for
  their route and pass a real `FormLoadEvent`, so `showDialog(arg)` arrives
  as `e.arg` instead of as a bare argument.
- **The file.** `version: 9`, refused by any older Wrench, and the other way
  round. No back-compat was the rule from the start.
- **The editor.** `LangHandler` changed meaning. It used to be "a method name
  the runtime calls". Now it is an event *slot*: an object, an event, the
  method wired to it or null, and the type a stub should write
  (`PressSample(of Button)`). Everything name-based went: typing `e` by the
  method's name, handler names offered as completions, the handler-prefix
  links in Find References, the refusal to rename a handler, and the
  `unreachable-handler` rule with its three quick fixes. In their place are
  two generic rules over the slots: `missing-handler` (wired to a method
  nobody wrote) and `handler-mismatch` (a wired method that takes two
  parameters, or whose annotation isn't the event's class).

The typing itself needed almost nothing, because T2 had already taught the
outline to read `e as PressSample(of Button)`. The first PR of this stack
made an annotated parameter *be* its class. From there completion after `e.`
fell out of machinery that was already there.

![Wrench's Code tab: typing `e.` inside `personNameKeyDown(e as KeySample(of Input))` lists KeySample's members — alt, code, ctrl, key, keyCode, kind, preventDefault, shift, source: Widget? — and the Procedure dropdown reads "KeyDown — personNameKeyDown"](assets/2026-09-30-a-handler-is-what-you-wire/e-completes.png)

![The Properties panel for the personName Input: its Events rows show KeyDown wired to personNameKeyDown and every other event (none)](assets/2026-09-30-a-handler-is-what-you-wire/events-wiring.png)

## The consequence nobody wrote down

The first run of the corpus gates after converting the samples failed with
over a hundred findings, all the same:

```
hello.wrench f_1 … not-imported PressSample is in module "gui/toolkit": add import …
```

The design's § 5.1 says a class named in an annotation is a use of the class.
Once annotated parameters were typed, the `not-imported` rule started treating
them that way, exactly as designed. What that means in practice had not been
written down: every stub Wrench writes needs imports too, or the first
double-click on a button puts a warning under the method it just wrote. So
the stub writers (the double-click, New handler…, a menu item's View Code,
Generate Event Handler, the missing-handler quick fix) now add the imports
the type names, through a small public module, `type-imports.ts`, that maps
a class to the module it comes from. `ListBox` comes from `gui/lists`, not
`gui/toolkit`. A test caught that assumption, which was mine, before any
user could.

## Twenty-two samples, mechanically, then by hand

The samples were converted by a scratch script: wire each `<object>_<Event>`
method, rename it to the name Wrench now suggests (`helloButtonClick`,
`formLoad`), annotate its parameter with the event's class, and add the
imports. That covered almost every handler. The seven places where one
handler called another took judgment. Resizable Notes' menu items forwarded
to its toolbar buttons, and Address Book's double-click forwarded to its Edit
button. With a typed `e`, those calls would have passed `null` into a
parameter that claims to be a `PressSample`. They became small private
methods that both handlers call. The Card dialog's `Form_Load(arg)` became
`formLoad(e as FormLoadEvent)` with `var arg = e.arg`.

Then the real proof. The browser smoke opened every sample, ran it with F5
and drove it through real input: Address Book's modal card, Minesweeper's
shared level buttons, Sketch Pad's strokes, Sticky Notes made into an app.
All passed, plus the smoke's own key-handling project, rewritten with
explicit wiring. F12's two library samples landed mid-session, went through
the same pass, and the smoke ran again on the rebased branch: twenty-two
checks, Phone Book importing its library included.

## Seventy tests, and one fixture helper

About seventy tests pinned the old behaviour. Most of the runtime ones
weren't about naming at all. They tested a form's lifecycle, drag and drop,
or stepping, and wrote their handlers as `button1_Click` because that was
shorter. Rewriting each with an explicit map would have buried their subject.
So those files wire their fixtures through `test-wiring.ts`, a test-only
helper labelled as exactly that. The files whose subject *is* the wiring
(shared handlers, the store, the Events panel, references, collaboration)
spell it out. One test now pins the rule itself: a method named
`button1_Click`, with nothing wired, does not run.

Some of those tests had been quietly wrong. A collaboration test wired
`GotFocus` on a Button, and a Button has no `GotFocus`; its event is
`Focus`. Under the old convention nothing checked, because any
underscore-shaped name got written. With explicit wiring the store refuses an
event the control doesn't have, and the test finally tested something.

## What didn't go to plan

- **One undo step, mostly.** The design asks for the method and its wiring
  in one undo step. The store keeps code out of model undo on purpose (the
  code editor owns its own history), so undo takes the wiring back and
  leaves the method, as New handler… always did. Changing that is bigger than
  this slice, so it is noted rather than hidden.
- **A stuck key.** Scripting the completion screenshot, `press Enter`
  auto-repeated in the driven browser and filled a scratch copy with four
  thousand blank lines. It was the same driver quirk this project had
  already met with raw key codes. The fix was to avoid `press` altogether:
  seed the line, click at its end, type one character.
- **Measuring before a scroll.** The next attempt measured the target line,
  then jumped with the Outline, which scrolled. The click landed on the wrong
  line. Measure after the last thing that moves.

## What to keep

- **When a rule starts to apply somewhere new, run the gate before you trust
  the design.** "An annotation is a use" was in the design. That every stub
  must therefore write imports was not, and the corpus gate is what said so.
- **A convention hides wrong tests.** Anything name-shaped passed, so a test
  could wire an event that didn't exist. Making wiring explicit turned those
  into real checks.
- **Separate a fixture's shorthand from its subject.** A labelled test helper
  kept the runtime tests readable. The tests about wiring spell it out.
