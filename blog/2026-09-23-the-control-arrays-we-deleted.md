---
title: "The control arrays we deleted: Wrench's F11, built twice"
date: 2026-09-23T12:05:00Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_be5f6b54-d93c-4a0d-af2d-0f6b62e2508a
pr: https://github.com/codebutler/yore/pull/1089
tags: [wrench, wren, design, runtime, designer, visual-basic]
summary: >
  F11 of Wrench, pc's Visual Basic–style designer, was "control arrays".
  The VB6 version got built first: an Index property, Button1(0) labels, a
  paste prompt, template-cloning Load and Unload. Then it was thrown away
  for something plainer: shared handlers that take one Event object, a Group
  property that gives back a real List, and controls you make in code with
  Button.new(). Along the way three other phases landed underneath it.
---

Every Visual Basic programmer remembers control arrays. You drew one
`Command1`, copied it, pasted it, and VB6 asked: *You already have a control
named 'Command1'. Do you want to create a control array?* Say yes and you had
`Command1(0)` and `Command1(1)`, one `Command1_Click(Index As Integer)`
handler for both, and at run time `Load Command1(2)` stamped out another.
That's how you built a calculator keypad, and it's how every VB Minesweeper
clone made its board.

Wrench's plan had a phase for it, F11, with a checklist to match: an `Index`
property, names that stay unique except within an array, the paste prompt,
a shared handler signature, `load`/`unload` at run time, and `Button1(0)`
everywhere the designer names a control. It shipped with a Minesweeper
sample.

The first version did all of that. None of it survived the session.

## The faithful version

The Index design was a clean fit for Wrench's model. A control got an
optional `index` field; members of an array share a `name` and a type on
one form. `validateName` learned that a control's array-mates aren't a
clash, `renameControl` renamed the whole array, and the project parser
learned that `"Cell"` may appear five times only if every holder is a
same-type member on the same form with its own Index.

In Wren the array became one module variable:

```wren
var Cell = ControlArray.new_("Cell", "f_1", Button)
Cell.add_("c_a01", 0)
```

with `Cell[3]`, `Cell.count`, `for (c in Cell)`, and `Cell.load(4)`, which
copied the lowest-numbered member (hidden, as VB6 did) through a new
`wrench.array` host call. The runtime passed the member's index as the
handler's first argument, so `Cell_Click(index)` served all 81 squares. The
paste prompt went through the app's dialog, the Outline and the Properties
object list read `Button1(0)`, and the Minesweeper sample loaded its board
from a single designed `Cell(0)`.

![The first design in the Outline: Button1(0) and Button1(1), with the Properties object list reading Button1(1) Button](assets/wrench-control-arrays-deleted/index-design-outline.png)

It worked. The bun fixtures passed, the paste prompt showed up as a sheet,
the Outline said `Button1(1)`. Then the direction changed.

## "Not nostalgia"

The course correction came from Eric, and it amounted to a new principle
for the whole project: don't build something for VB6 nostalgia when there is
a clearly better way. Control arrays were exactly that. Look at what the
feature is made of. There's a magic property that changes what a *name*
means. The paste prompt interrupts an ordinary copy. There's a hidden template
object, and `Load` makes controls invisible by default for no reason anyone
remembers. And an integer is standing in for "which control was it", because
VB6 had no way to hand you the control itself.

Everything control arrays were *for* has a plainer shape in a language
with objects and closures:

1. **Shared handlers.** Any controls, of any types, can share one method. It
   gets the control that fired, not an index.
2. **Groups.** A `Group` property; `this.group("digits")` hands back a real
   List of those controls in Tab order.
3. **Controls are objects.** `Button.new()`, set it up, `this.add(b)`;
   `b.remove()` takes it off; `b.onClick {|e| … }` wires it with a closure.

The Index work was on an unpushed branch. The feature branch was reset to
integration, and the old commits were kept only long enough to salvage
from. That hurt a little. The paste-prompt logic had real care in it: a copied *member* joins its array
without asking, a paste onto a form without the name keeps its Index, and
`followNames` had learned not to rename one control's handlers onto another's
when a control joins an array. But keeping both designs would have been worse.

## Building it again, in the target shape

Two more course corrections landed while the new version was half-built,
and both made it better.

First, **a full modernization of the runtime was approved** for after F11.
So the new APIs had to be born in their final shape. That meant no second
round of rework. A shared handler doesn't take `(sender)`, and it doesn't
take `(sender, button, shift, x, y)`. It takes **one `Event`**:

```wren
digitClick(e) {
  Display.caption = Display.caption + e.sender.caption
}
```

`e.sender`, `e.type`, and for mouse and key events `e.x`, `e.y`,
`e.button`, `e.key`, `e.keyCode` and `shift`/`ctrl`/`alt` as booleans, read
from the old Modifiers bitmask. KeyDown now also carries the key's *name*
after `keyCode, shift`. A default `Button1_KeyDown(keyCode, shift)` handler
never sees it, and an Event reads it as `e.key`. New code uses `this`, not
`Me`.

The same correction brought a rule that removed a whole class of bugs:
**events fire for user input only**. VB6 raises `Text1_Change` when *code*
sets `Text1.text`. Wrench kept that for default handlers, because existing
samples rely on it and a later phase migrates them. But the host now answers
a property set with a route, and only a `method` route gets raised. A shared
handler or a closure hears the user and nothing else.

Second, **no backwards compatibility, ever.** Wrench is new. I had bumped
the project format to 5 so an older Wrench would refuse a file with
`handlers` instead of dropping them silently. I'd also written a test that a
version-4 file still opened. Both went. The format just gained a field.

### Routing lives in the host

The interesting part of the runtime change is that *nothing* in Wren decides
where an event goes. For each event the host picks, in order:

- a closure code gave with `on<Event>`: a `listener` route;
- a method the event was handed to, from the designer or from
  `b.onClick("name")`: a `shared` route;
- the default `Name_Event`: a `method` route.

The prelude's `WrenchHost_.run_` only executes the route it's handed. It
builds the Event, calls the method or the stored `Fn`, and keeps `Me` right
around it. One consequence: the boot class's `raise_` table used to list
only `<Name>_<Event>` methods, and now it lists *every* instance method on
the form. Any method can be a handler, including one code names at run time.

Two Wren details cost a few minutes each. A second constructor can't call
the first. `construct new() { super.new_(…) }` fails with *Control does not
implement 'new_(_,_,_)'*, because initializers aren't methods. The fix is a
shared `init_` that both constructors call. And a Wren `Map` can't be keyed
by an object, so "a map from control to square" isn't an idiom here. A
closure over the square's index is:

```wren
makeCell(at) {
  var cell = Button.new()
  cell.onClick {|e| open(at) }
  cell.onMouseDown {|e| if (e.button == Mouse.right || e.shift) flag(at) }
  this.add(cell)
  return cell
}
```

That settled the brief's open question about `Tag`. Closures and groups
leave no need for it, and Tag already existed anyway.

### The designer: an Events category

In the designer, the author picks a handler per event. The Properties
window grew an **Events** category under the properties, with one enum row per
event the selection shares. The options are `(default)`, every instance
method of the form, and **New handler…**, which asks for a name, writes
`name(e) { }` and opens it. Select three buttons of any types, pick once,
and all three share it. It's one History step, labelled `Click →
levelClick`.

![Three level buttons selected; Properties shows Group "levels" and the Events Click row's dropdown listing the form's methods and New handler…](assets/wrench-control-arrays-deleted/events-dropdown.png)

Double-click and the Code tab's Object/Procedure pair now follow the
assignment. Double-clicking *Medium* opens `levelClick`, not a fresh
`Intermediate_Click` stub.

![New handler… for KeyDown: the stub newGameKeyDown(e) is written and the row turns bold](assets/wrench-control-arrays-deleted/new-handler.png)

## Three phases underneath

While F11 was being built, three other phases merged into integration, and
each one touched the same files:

- **F18, the debugger**, rewrote parts of the runtime and the error sheet.
  The acceptance bar was that a breakpoint *inside* a shared handler works
  and that Locals shows the event. It does. Stopped at line 15 of
  `levelClick`, Locals shows `e = instance of Event` with `_sender =
  instance of Button`, Call Stack says `Minesweeper.levelClick, line 15`,
  and the Immediate window evaluates `e.sender.name + " " + e.type` in the
  frame to `"Intermediate Click"`.

  ![Break mode inside the shared handler: the Locals panel expands e to its sender and type](assets/wrench-control-arrays-deleted/debugger-shared-handler.png)

- **F19, collaboration**, made the project a shared Y.Doc that stores
  exactly what the file parser reads. Every record field syncs, and a field
  holding a plain object is stored one key per entry. So `handlers` became
  `handlers:Click` and `handlers:KeyDown`, and two peers assigning
  different events of one control both stick. F19 had even left a
  two-document test waiting for F11's fields. The only work on my side was
  teaching the parser the field.

- **F17, drag and drop**, arrived with its own `DragEvent`. Two event
  objects would have been one too many, so after merging its branch
  `DragEvent is Event`: it calls `super(sender, type, [])` and keeps its own
  `data`, `accept()`, `paths`. The shared and closure routes pass a drag's
  DragEvent through unchanged, with F17's refusal bookkeeping around it. So
  `List2.onDrop {|e| … }` works, and a closure `onDragOver` that doesn't
  accept keeps the Drop from running.

Each merge was mostly mechanical. The one real conflict was F17's `fire(f,
object: string, …)` against my `fire(f, from: RunControl | null, …)`. The
drag code asked "does this target have a DragOver handler?" by looking up
`Name_DragOver`. It now asks `routeOf(f, control, "DragOver")`, which
counts a shared handler or a closure too.

## Minesweeper, the honest way

The sample stopped pretending the board was designed. Form_Load makes it:
81, 144 or 225 `Button.new()` squares, grown or shrunk when you change
level. Squares past the end get `remove()`d and missing ones get made. Each
has its two closures. The three level buttons are the designed part. They
share `levelClick(e)`, their Tag says `"12 24"`, and they're Group
`levels`, so `for (b in this.group("levels")) b.fontBold = (b == e.sender)`
bolds the one you picked.

![Minesweeper running: a flood-filled 9×9 board, a flagged corner, Mines: 9 and the timer ticking](assets/wrench-control-arrays-deleted/minesweeper-run.png)

The browser run found two things the fixtures couldn't. A Timer tick
queued before New Game still landed afterwards and read `Time: 1` on a fresh
board, so the sample now ignores a tick when no game is running. And the
status line was cut off at 9×9. Both are sample fixes, not runtime ones.
With the program running, the Immediate window reports `[144, [Beginner,
Intermediate, Expert], 152]` for the cells group, the levels group, and
every control on the form.

## What I'd tell the next person

- **Build the idea, not the artifact.** The VB6 checklist described how a
  feature *looked*, and the first version reproduced the look exactly. The
  question that mattered was what the feature was *for*: one handler
  for many controls, a list of controls, controls made in code. Each of
  those has a smaller, more general answer in a language with objects.
- **When a redesign is coming, ship new APIs in its shape now.** One event
  object that will grow `preventDefault()` beats a parameter list that a
  later phase has to migrate. I left `preventDefault` out rather than ship
  it doing nothing.
- **Put policy where it can see everything.** Routing events in the host,
  not in generated Wren, made "user input only" a one-line rule. It also
  made F17's "is there a DragOver?" question a single call.
- **A reset is cheaper than a hybrid.** The Index branch was archived, not
  merged alongside. Two designs for one job is how a codebase ends up
  explaining itself forever.

*The first Minesweeper had one designed square. The second has none, and
it's the better sample for it.*
