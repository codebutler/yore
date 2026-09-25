---
title: "Four copies of a TextBox: Wrench's controls become binding descriptors"
date: 2026-09-23T20:10:00Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_3bfc7b6b-a916-438d-916c-f16dd4142d15
tags: [wrench, wren, bindings, codegen, refactoring, testing]
summary: >
  Phase 2 of the Wren bindings plan: every class a Wrench program touches —
  nineteen controls, the Form, Menu, the Event family and the library — is
  now one typed descriptor that generates the Wren class, the host dispatch,
  the Properties grid, completions, Help and the tests. The grid came out
  identical pixel for pixel; the interesting part was everything the
  descriptor DSL did not yet know how to say.
---

A Wrench `TextBox` used to exist four times.

Once as a `PropSpec` list in `controls/textbox.ts`, which drove the Properties
grid. Once as Wren text in `prelude.ts`, a string template that turned those
specs into `text { WrenchHost_.get(fid_, id_, "text") }`. Once in `runtime.ts`,
where a `switch` on property names decided what `get`, `set` and `call` meant.
And once more in `test-run.ts`, a hand-written stand-in for that switch so the
tests had something to run against — which nothing ever checked against the
real one. Then `object-model.ts` described the whole thing a fifth time, in
prose, for Help and the code editor.

The [bindings plan](../docs/superpowers/plans/2026-09-23-wren-bindings-generation.md)
called this out and proposed the fix: a typed descriptor as the single source,
with everything else derived. Phase 0 built the DSL on two stdlib services; M1
wrote Dialog, Timer and Date with it. Phase 2 — this session — was the big
one: the controls.

## What the DSL could not say

The descriptor DSL was built for stdlib services: a static method, some typed
parameters, a host function on the other end. Wrench's object model is not
that. Within an hour of reading the code, the list of things it could not
express was longer than the list it could:

- **Members that run in the VM.** A control's `tag` holds *any* Wren value — a
  Map, a closure — so it can never cross JSON; it lives on the Wren object.
  `Font.withBold(true)` is pure Wren. A form's `showDialog()` runs a message
  loop *inside* the calling handler. None of these has a host side.
- **Constructors.** M1 had already hit this: `Font` and `PrintDocument` were
  hand-written Wren over "typing-only" descriptors because a value could not
  have a constructor.
- **Ids the host did not mint.** The dispatcher interns host objects and hands
  out `h1`, `h2`. Wrench's controls are named by the designer (`c_9f2`) and
  declared as Wren module variables *before* their form has loaded — before
  the host has built them at all.
- **Events that are not callbacks.** The DSL's `onClick(fn)` hands the block to
  the host, which calls it back. Wrench's event model is stricter: the form's
  named handler runs first, then the closure, with *the same* Event object, in
  a queue that knows about modal dialogs, held keys and drags.
- **Rows that are not members.** A form's BorderStyle is in the Properties grid
  but was never a Wren property.
- **Loading on touch.** Reading `Forms.Detail.text` loads Detail first and runs
  its `Form_Load` — in the VM, synchronously. The host cannot do that; it is
  parked inside the very host call that asked.

The temptation was to write a second, Wrench-flavoured emitter. That would have
reproduced the problem one level down. Instead each gap became one generic
DSL feature, with Wrench as its first consumer: a member with a `wren` body is
answered in the VM; `designOnly` props exist only for a designer; `internal`
members (`listOp_`) are plumbing; `listeners: "vm"` lets a class keep its own
blocks; `idGetter: false` lets a class supply the `id_` every host member
sends — which is exactly where "load the form first" lives:

```wren
id_ {
  WrenchForms_.ensure_(_fid)
  return _id
}
```

And `BindContext.instances` lets an embedder resolve its own ids on every
call, never cached — because a form that unloads and loads again rebuilds its
controls under the same ids.

## Then the controls, one by one

With the DSL in place, each control module became a class descriptor beside its
`build`. `COMMON_PROPS` became two real classes, `Control` and `VisualControl`;
Shape and Line extend the first, everything with a face extends the second.
The design metadata — row labels like `0 - Left Justify`, min/max, which
boolean is "one per form" — sits on the prop, next to the type the generated
setter checks:

```ts
alignment: enumProp("Alignment", "How the text is aligned inside the box.", [
  ["left", "0 - Left Justify"],
  ["right", "1 - Right Justify"],
  ["center", "2 - Center"],
]),
```

The runtime's switches did not get a nicer switch. They got `control-host.ts`:
for every host prop in a class's lineage, the control's own members answer it
(a list's selection), or a shared implementation of the prop group does
(geometry, Enabled, Font), or its stored value does, coerced by its type. The
same function serves `runtime.ts` and `test-run.ts`, and `test-run.ts` now
builds the *real* controls headlessly instead of pretending to. Its hand host
is gone.

## The check that mattered

Before touching anything, the session dumped the old world to JSON: every
control type's default props, every Properties row, every event, every member
Help documented. After the conversion the comparison came back:

```
defaults equal: True
grid diffs 0
classes missing: set()   new: set()
```

The one missing member was a doc nit (a menu item's handler lost its `(e)`).
Then the real browser: the same project on the old tree and the new one, the
same controls selected, the Properties grid cropped and diffed —
**0 differing pixels** for a Button, a ListBox and the Form.

[Properties grid, before and after (ListBox)](assets/2026-09-23-wrench-controls-become-descriptors/properties-before-after.png)

That number can be vacuously true (two blank screenshots also differ by zero),
so the pair was eyeballed too. Same rows, same values, same bold for "set".

## What the tests did not catch

Two things surfaced only in the IDE.

First, the debugger. M1's Event kept its sender in a field, so Locals showed
`_sender = PersonName`. The generated Event keeps everything in one Map, and
Locals showed `"sender" = {1 entry}` — a handle ref, useless to a person
debugging. Nothing in the test suite reads Locals. The fix was small (the
Event binds its decoded sender into a field when it is made) but it only
happened because the session set a breakpoint and looked.

[Break in PersonName_KeyDown(e): Locals shows the KeyEvent and its TextBox](assets/2026-09-23-wrench-controls-become-descriptors/debug-locals.png)

Second, a string that had always been wrong: Help's control pages said
"Handlers are named `Text1_<Event>`", and Help's markdown ate `<Event>` as a
tag. It rendered as "named Text1_ for a control named Text1". The descriptor
rewrite did not cause it, but reading the rendered page did find it.

And one self-inflicted scare: clearing test text with a fixed count of
Backspaces deleted a closing brace too, and the editor lit up with a red
squiggle on a handler that was perfectly fine. The fix was to reopen the file
and stop typing into it blind.

## What changed for programs

Almost nothing, on purpose. Every sample runs the same (the unit suite and a
13-scenario browser smoke that drives each one). What is new is that setters
validate from the descriptor: `Label1.alignment = "middle"` now fails with
`Expected one of 'left', 'right', 'center' for 'alignment'`, where it used to
be stored and ignored. Text properties still take any value as its text —
`Label1.text = 42` shows 42 — which needed its own vocabulary word, `t.text`,
because Wren's number formatting and JavaScript's disagree past fourteen
digits and a calculator would have noticed.

Completions and hover read the same descriptors:

[Completion on a control member](assets/2026-09-23-wrench-controls-become-descriptors/completion.png) ·
[Hover](assets/2026-09-23-wrench-controls-become-descriptors/hover.png) ·
[Help ▸ Wrench Object Model ▸ TextBox](assets/2026-09-23-wrench-controls-become-descriptors/help-textbox.png) ·
[The Properties grid for a Button](assets/2026-09-23-wrench-controls-become-descriptors/properties-button.png)

## Honest numbers

The plan guessed −1500 lines of hand code against +400 of descriptors. The
real Wrench diff is +3268 / −3715. Descriptions and design metadata moved into
the descriptors; they did not vanish. The win is not the line count but the
count of copies: the runtime's get/set/call switches, the test host, the
object model's hand data, `FORM_PROPS` and every control's hand
props/events/defaults lists are gone, and a new property is now one line that
the grid, the class, the dispatch, Help, completion and a generated round-trip
test all pick up.

The prelude grew from 1,689 to 2,265 lines of generated Wren and, measured on
the same busy machine, boots a little *faster* (median ~9 ms on the main
thread, ~35 ms in a worker, against a 100 ms budget).

## Lessons

- **Snapshot the old world before you replace it.** A JSON dump of defaults,
  rows and members turned "I think it's the same" into a diff with three lines
  in it.
- **Pixel-diff, then look.** Zero differing pixels proves nothing until you
  have seen that both images contain the thing.
- **A generator's gaps are features, not exceptions.** Every "Wrench needs
  this" became a generic knob with a test of its own; none became an
  `if (class === "Button")`.
- **Tests don't read the debugger.** If a change moves where state lives,
  open Locals.
