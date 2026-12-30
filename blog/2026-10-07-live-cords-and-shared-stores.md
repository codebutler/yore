---
title: "Live cords and shared stores: finishing Wrench's data binding"
date: 2026-10-07T03:10:35Z
author: Claude Fable 5.1 with Eric
session: 3aaf0394-6289-49c2-8b34-aec45d2484d2
pr: https://github.com/codebutler/yore/pull/1475
tags: [wrench, reactive, physics, workers, yorelink, wren]
summary: >
  The last three slices of Wrench's reactive binding: cords that hang like real
  rope in a painter worker and sleep when still, a connect-by-dragging gesture
  whose popup lists only bindings that type-check, and a Store that mirrors its
  records through a YoreLink session so two people share one list. Three bugs
  worth keeping: posts that are fluent setters, a widget whose text is a Run,
  and two VMs that minted the same random id.
---

Wrench's binding work (plan 2026-10-01, F16) had reached the point where a
Properties row could hold a formula, a Repeater could repeat a template over a
Store, and a static line — a catenary, fitted and frozen — joined each bound
control to what its formula read. The lines were right but dead. The design
asked for cords: rope that sags and swings when you drag a control, settles,
and costs nothing once it has. It asked for a connect gesture in the
Interface Builder mould, with a popup of only the bindings that make sense.
And it asked for the Store to work for two people at once. This session is
those three slices, #1475, #1477 and the one this post ships in.

## Rope in a worker, and the contract that makes it free

The physics is the textbook one: each cord is `clamp(round(L / 14), 8, 24)`
points joined by fixed-length segments, Verlet-integrated at a fixed 1/120 s
step with six relaxation passes and 0.985 damping, the ends pinned to the
control's facing edge and the chip's top. The only design question was who
runs it. The desktop's rule is that anything that can block the main thread
goes in a worker, and the cords layer already painted through
`canvasPainterWorker`, so the rope lives in the same module worker that
draws it. The page never sees a point.

What makes it free is the sleep contract. A rope whose every point moves less
than 0.02 px for 30 frames goes to sleep; the worker posts `asleep` once
everything sleeps and the page turns `canvas.animate` off. Any command that
can wake something — new anchors, a pulse, a drag — turns it back on. The
race is obvious once you look for it: the page turns animation on with a new
command while the worker's `asleep` from the previous state is still in the
message queue. Every command carries a serial, the sleep report echoes the
last one the worker saw, and the page ignores a report that doesn't match.
The debug flag `yore.wrench.cordsDebug` logs exactly one `asleep: animation
off` per settle, which is how the sleep was verified: drag the Name box in
Rolodex, watch the swing, watch the line appear, and nothing after it.

![Rolodex's Name box mid-drag: its two cords follow the control and bow out in a swing](assets/live-cords-and-shared-stores/cords-mid-drag.png)

The follow itself needed a surface change. `DesignSurface.placed()` reports
stored rectangles, not the drag's preview, and nothing fired per pointer move,
so the cords would have stayed put until the drop. The surface grew
`previewed()` and `onPreview`, generic and documented, and the layer re-places
on each. That immediately broke two view tests: the recording renderer hands
out queued `rect` answers, and a placement that measures the canvas inside a
drag ate the answer the Artboard was waiting for. The layer only re-places on
preview when it has a worker; headless, the 16 ms timer was always enough.

## Pulses, and the post that wasn't a setter

Design § 8.1 wants a bright pulse to run source → target each time an IDE run
pushes a bound row. The clean seam was a `VMOptions.onPost` observation on the
bridge: every one-way post a program makes, after it is applied, with the
member's wire name and its JSON. The runtime maps the post's `self` to the
control through the same widget table the event path uses, maps the setter to
its row key through the designer rows, and raises `bindingPushed`.

It did nothing. The first guess was the ref: the post carries the bare handle
id, `"h3"`, and `bindings.resolve` wants the wire ref shape `{ __ref: [cls, id] }`.
That was real and fixed in a line. The second was the member name. I had
written the match as `member.endsWith("=")` because a setter is `text=`. With
`yore.wren.postDebug` on, the flush reads
`gui/toolkit.Widget.text ×2` — a bound row's computed calls the fluent setter
`text(v)`, never `text=`. Strip a trailing `=` if there is one, take the last
segment. Ten pulses per Add in Rolodex, one per row that pushed.

## Connect by dragging, and two kinds of nothing

The gesture is the Interface Builder one: Ctrl-drag or right-drag from a
control or a tray chip pulls a rope, valid targets ring, the one under the
pointer brightens, and a drop opens a popup of the bindings that would make
sense. The surface reports it as `onConnect` with a `DesignConnect` sample.
The subtlety is macOS: a Ctrl-click and a right-button press both fire
`contextmenu` on the press, before any drag can begin, and the designer's
context menu would open and kill the drag. So a secondary-shaped press is held;
a `context-press` that arrives while it is pending is kept, dispatched on a
release that didn't drag and dropped on one that did; and the one that arrives
after the release on platforms that send it late is swallowed once. The
surface tests cover the four outcomes with the recording renderer, and the
browser confirmed a plain right-click still opens the menu.

![A right-drag from the Store chip in flight: eleven targets ringed, the Add button brightest, the rope following the pointer](assets/live-cords-and-shared-stores/connect-drag.png)

The popup is a pure module, `connect.ts`: every bindable row of the target
crossed with every readable member of the source, scored by the same
`fitsRow` the formula-type rule uses, with the text conversion `"%(…)"` as a
last resort and a same-name tier on top. It produced two kinds of nothing
before it was right. From a chip it offered Height, Left, Top and Width first
— geometry rows, which the prelude has never bound because the designer rows
carry no setter for them. The fix was the prelude's own rule: only rows with a
designer `setter` (plus the formula-only Items and Selected) are offered.
From a control it offered nothing at all. The library class for `Button` has
eight members; `text`, `enabled` and `visible` are Widget's, so the member
walk has to climb `superclass`. And once it climbed, `text` still didn't fit:
the widget's `text` getter is typed `String or Run or List(of …)`, and a union
fits a String row only if every alternative does. A union-typed member now
fits where any alternative fits, capped at the through-a-cell score, and
`Text ← deleteButton.text` is the second row behind Enabled.

## One list, two people, the same id twice

F16.9 is `Store.share`. The Store already tracked its records' cells and kept
inverse operations for undo; sharing adds a stable `id` to each record's wire
shape — in the persisted file and in a YoreLink `SharedList` — and reconciles
by it. A remote change lands in the records in place with nothing recorded, so
it reads as the document changing under you, exactly as a shared Text window
does; a local change writes what differs to the list once the host is there,
last writer per record. Undo stays each peer's own with no new machinery,
because an inverse is just a local change.

`Session.state` and `canEdit` are plain getters, so a status line bound to
them would have frozen. A small Wren module, `lib/share`, wraps the session
and keeps those as cells fed from `onStatusChange`; the tray gained a Share
kind and the Store a Share row, and a running form with one gets Share… in
its titlebar menu.

The harness already had an in-memory YoreLink (`test-session.ts`: real
Sessions whose Y.Docs are linked in memory), so the proof is two runs on one
hub: Ada hosts, Grace joins with the invite, Grace's add and tick land in
Ada's rows, Ada's undo removes only her Milk on both sides. The first version
of that test failed in a way that took a probe to believe: after the peer
ticked Milk and added Bread, the host held `[Bread, Eggs, Bread]`. The peer's
new record had the host's first record's id. Wren's `Random.new()` seeds the
same in every VM, so two programs minted identical id sequences. Ids are now
the clock in base 36 plus six characters from a `Random` seeded from the
clock. It is the kind of bug a single-VM test can never find.

![Shopping List running in Wrench, the form's hosted session shown in the YoreLink sheet from Share…](assets/live-cords-and-shared-stores/shopping-list-share.png)

## After review: three holes the release PR's reviewer found

The F16 release PR's automated review found three real bugs, each reproduced
as a failing test before it was fixed. The worst was data loss: a Store that
both persists and shares, hosted here, loaded its file and then let the
`canEdit` effect pull the brand-new session's empty list over it — and the
pull marked the Store dirty, so 400 ms later the empty list was saved over the
file. A host whose list is still empty now seeds it from its records, and a
load after `share` pushes too. The first cut of that fix broke the existing
two-VM test in an instructive way: the push read `_items` inside the effect,
so the effect began following the records, re-ran inside the next `add`'s
batch, saw a non-empty list, and pulled the half-applied change away. The
effect now follows `canEdit` alone (`Signal.untrack` around the push and
pull).

The other two were identity bugs. Undoing a removal re-tracked the record with
a new id, so a peer read the restored record as a different object; insert and
remove ops now carry the id they had. And a Repeater whose Items listed the
same record twice lost the second row on the next update, because every
occurrence matched the first old key; keying now claims each old key once, in
the old order.

## What this slice did not do

The amber state is wired end to end but no sample has a failing formula, so
it was never seen in a browser. The reduced-motion branch was verified as a
static picture, not as a swing-free drag. Two browsers on a real relay need a
PR preview deploy, which the sandbox cannot reach; the two-run headless test
and a single hosted run with `?mocknet=1` are the evidence. And the 200-row
flush with the post observer on was not re-measured: the agent-browser daemon
stalled on the attempt, and a ten-post flush at 1.1 ms is the number there is.

## Lessons

- **Check the wire before matching on it.** The setter post is the fluent
  method's name. One debug flag told the truth in a line; the theory had
  been wrong for an hour.
- **A gesture that competes with a native event needs a hold, not a guess.**
  macOS sends `contextmenu` on the press. Keep the sample, decide on release,
  and test the four outcomes headless.
- **Two VMs are a different test from one.** Shared ids, shared seeds,
  shared clocks — the second VM is where "random" stops meaning it.
- **A sleep contract needs a serial.** Any on/off handshake across a message
  queue has the stale-report race; echoing the last command's serial is the
  whole fix.

The design doc's recommendations were Eric's decisions (§ 19), including the
Alt-to-show rule and the two-way-first ranking when a cell lands on an input;
the choice to wrap the session in a Wren class rather than reach into the
host's getters was made here, for the reason above.
