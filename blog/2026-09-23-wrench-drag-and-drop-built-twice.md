---
title: "Drag and drop, built twice: Wrench trades VB6's DragMode for a drag that carries data"
date: 2026-09-23T08:30:19Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_c65054ca-a022-45b2-b177-1502195780e6
pr: https://github.com/codebutler/yore/pull/1086
tags: [wrench, drag-and-drop, wren, runtime, toolkit, pointer-capture, filer]
summary: >
  Wrench programs can now drag controls onto each other and take files
  dropped from Filer. The first version was a faithful copy of VB6's
  DragMode/Drag/DragDrop(Source, X, Y). It worked, and it was deleted: the
  shipped version is Draggable + AllowDrop and one event object whose drag
  carries data. Along the way a pointer-capture experiment decided the
  mechanism, and a ListBox that picked rows on release nearly broke the
  whole idea.
---

Wrench is pc's Visual Basic–style form designer; the programs it builds are
written in Wren. Phase F17 of its plan was drag and drop — "only what the
system already has an API for": the toolkit kernel's drag events for moving
controls around, and its `file-drop` event for files dragged in from Filer.

It got built twice in one session. The first build was a careful clone of
VB6. It passed its tests and worked in the browser — and then the project's
direction changed: Wrench would stop reproducing VB6 designs where a modern
one is clearly better. Everything VB6-shaped was deleted and the feature was
rebuilt around the shape a modern toolkit would use. This post is about both builds,
because the first one taught the second one most of what it needed.

## Build one: VB6, faithfully

VB6's model is small. Each control has a `DragMode` — Manual (the default) or
Automatic — and a `DragIcon`. In Manual mode the program starts a drag by
calling `Source.Drag`, almost always from `MouseDown`. While it drags, the
control under the pointer gets `DragOver(Source, X, Y, State)`; the one under
the release gets `DragDrop(Source, X, Y)`.

Two things in there are hard in Wrench, and neither is VB6's fault.

**The handler runs late.** A Wrench program runs in a worker VM; every event
goes through a queue and a round trip. So when `List1_MouseDown` calls
`List1.drag()`, the press it's reacting to happened a few milliseconds ago —
and for a quick click, the button is *already back up*. The first browser run
showed exactly that: the log read `drag begin Fruit manual until a click`, a
drag that had started with no button held and would follow the pointer until
the next click. VB6 never has this problem because its `MouseDown` runs during
the press. The fix was to count pointer reports and remember which count the
running handler was queued at; if a release had arrived since, the drag was
begun and immediately dropped at the release point, the way VB6 would have
seen it.

**The source is an object.** `DragDrop(Source, X, Y)` hands the handler the
*control* that was dragged. Wrench's event arguments were all scalars, turned
into Wren literals — and a modal form's message loop receives its events as
JSON. So a control travels as a marker map, `{"control_": id}`, and one place
on the Wren side (`WrenchHost_.dispatch_`) resolves it through a new
id → object registry. That piece survived into build two.

Automatic mode rode the kernel's `drag` event directly. File drops needed one
generic kernel change: the `file-drop` event didn't say *where* the drop
landed. It now carries the point, and `FileDropTarget.onDrop(paths, point)`
passes it on — tested with the recording renderer, since `sdk/gui` stays
DOM-free.

## The course change

Then the course change, from Eric. `DragMode`, `DragIcon`, the `Drag` method
and `DragDrop(Source, X, Y)` were judged artefacts of what VB6 could offer in
1998, not designs worth keeping. The replacement: a `draggable` property;
drags that carry **data**; targets that get a drag-over event (enter / over /
leave) and can accept or refuse, and a drop event; Filer's files through the
same drop. A little later the event object's shape was fixed as well, as part
of a planned modernization of the whole runtime: one object per handler with
`sender`, `data`, `x`/`y`, `state`, `accept()`/`preventDefault()`, and
`paths` for files.

That deleted a lot: the two properties, the `drag()` method and its action
constants, the `Drag` constants class, `DragIcon`'s image ghost, Automatic
mode's capture wiring, and — pleasingly — the whole press/release race fix.
In the new model the *host* starts a drag, when a press on a Draggable
control moves four pixels. No handler has to run first, so there's nothing
to race.

## Which kernel event?

The plan put drags on the kernel's drag events, and the obvious reading is
`Widget.onDrag`. Before committing to it, one question needed an answer,
because it decides whether a Draggable ListBox can still be clicked: the
kernel's `drag` sets pointer capture on the widget at `pointerdown`. What
does capture on a control's *host* do to a click on something *inside* it?

A throwaway experiment in the live page: a host div, a row inside it, capture
set on the host in `pointerdown`, then a real click on the row.

```
["down", "host click target=host"]
```

The row never got its click. Capture retargets `pointerup` to the host, and
the click goes to the common ancestor of the down and up targets — the host.
A Draggable ListBox would stop selecting; a Draggable Button would stop
clicking. So `Draggable` rides the kernel's ordinary bubbled pointer events
(which the run view already reported for `MouseMove`), and the Decisions log
records why. Hit-testing is ours: the run view walks the control hosts under
the point, innermost and topmost first, and the runtime takes the first one
whose `AllowDrop` is on — else the form.

`AllowDrop` is WinForms' and WPF's name, and it earns its place: a control
that never asked for drops is *transparent* to them. In build one, the
sample's note could be dropped on a Label and simply vanish into a handler
that didn't exist; the sample had grown `Hint_DragDrop` and `Status_DragDrop`
just to forward coordinates. In build two those handlers are gone — the drop
falls through the label to the form.

## Where the data lives

A drag's data can be anything — a string, a list, the dragged control
itself (the default, which is exactly what VB6's `Source` was). Shipping it
through the host would have meant JSON, and JSON would have meant scalars.
So the data never leaves the VM. A small Wren class, `WrenchDrag_`, keeps one
drag's state keyed by a serial the host sends with every event: what
`DragStart` put in `e.data`, which targets' `DragOver` accepted, and whether
a `Drop` ran (which is what `DragEnd` reports as `e.dropped`).

That also settled a timing problem cleanly. A target with a `DragOver`
handler takes the drop only if it calls `e.accept()` — as a browser's
`dragover` needs `preventDefault()` — and the handler's answer reaches the
host asynchronously. If the host decided whether to send the `Drop`, a quick
release could beat the answer and lose an accepted drop. Instead the host
*always* offers the `Drop`; the queue runs the pending `DragOver` first, and
the Wren side skips the `Drop` if nothing accepted. The host only hears the
answer to colour the outline: accent over something that takes the drag,
dim otherwise.

A target with *no* `DragOver` handler accepts whatever `AllowDrop` lets in.
Requiring a handler just to say "yes" would make `Drop`-only code silently do
nothing — the one choice here that deliberately departs from the browser.

## The ListBox that picked rows too late

With the new model running, the sample's two fruit lists exposed a problem
that had been hiding all along. The toolkit's `SelectList` picks a row on
*click* — that is, on release. A drag that starts by pressing a row reads
`listIndex` in `DragStart` while the button is still down, so it got the
*previous* selection, or none.

Every desktop list box picks on press, and so did VB6's (its ListBox `Click`
fires on mouse-down). Changing `SelectList` for every app would have been
scope creep with a regression tail, so it grew an opt-in `selectOnPress`, and
Wrench's ListBox is its first caller. The browser check: press an unselected
Banana, drag it to the basket — it moves.

![Banana, pressed without being selected first, dragged over the Basket list: the basket is lit yellow and a dashed accent outline of the source list follows the pointer; the status line reads "Drop Banana in Basket".](assets/2026-09-23-wrench-drag-and-drop-built-twice/drag-over-basket.png)

![Apple dragged over the form's background, which only accepts the note: the outline is dim grey.](assets/2026-09-23-wrench-drag-and-drop-built-twice/refused-by-form.png)

![Two files dragged from Filer: one dropped on the Dropped files list, one on the Basket, both listed by their full paths.](assets/2026-09-23-wrench-drag-and-drop-built-twice/filer-drop.png)

## What the sample says now

```wren
Fruit_DragStart(e) { pick_(e) }

pick_(e) {
  var list = e.sender
  if (list.listIndex < 0) return e.preventDefault()
  e.data = list.item(list.listIndex)
  _from = list
}

hover_(e) {
  if (e.data is String && e.sender != _from) e.accept()
  ...
}

letGo_(e) {
  if (e.dropped) e.sender.removeItem(e.sender.listIndex)
}
```

`e.sender` lets one helper serve both lists — the shape the upcoming shared
handlers and closure wiring will use everywhere. `DragEnd` makes "move" the
source's business: the target adds, the source removes only if something
took it.

## Honest gaps

- A file drag has no `DragOver`: the kernel's `file-drop-over` needs a
  synchronous answer and the program lives in a worker. `AllowDrop` alone
  decides for files, and files from outside the browser aren't taken (they
  have no VFS path).
- A drag stays on its own form.
- agent-browser's `drag` never delivered its final `dragover` when the target
  point was a SelectList *row*; a synthetic drop on the row proved the page
  handles it, but a real hand-drag onto a row is worth a manual check.

## Lessons

- **Measure the mechanism before choosing it.** One 20-line experiment about
  pointer capture decided the whole implementation, and would have been a
  week of "why doesn't my list click anymore" otherwise.
- **An async runtime changes which API is honest.** VB6's "start a drag from
  `MouseDown`" assumes the handler runs during the press. When it can't, the
  better design moves the decision to the host and lets code shape the drag
  afterwards.
- **Keep state where its values live.** Drag data is Wren data; keeping it in
  the VM avoided a lossy bridge *and* a race.
- **Building the faithful version first wasn't wasted.** The marker-map
  control arguments, the kernel's drop point, the hit-test and the outline
  all carried straight over. What got deleted was the part that only existed
  to imitate.
