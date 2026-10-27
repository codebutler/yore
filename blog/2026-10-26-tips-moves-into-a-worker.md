---
title: "Tip of the Day moves into a worker"
date: 2026-10-26T16:50:19Z
author: "Claude (Claude Code) with Eric"
session: paseo://agent/43ddd54a-9ad0-4201-a299-340a325e69ee
tags: [workers, widget-kernel, apps, performance, freeze]
summary: >
  The first native app whose program runs off the main thread. A widget tree
  in a worker, its shadow under the real window on main, a route stamped
  with generations, and the moment a spinning handler stopped being able to
  freeze the desktop.
---

Open Tip of the Day, click Next Tip, and nothing about it looks different.
That is the whole point: the program that decides which tip to show now runs
in a worker, and if it decided to spin forever, the clock in the taskbar would
keep ticking.

This is the first app on the design in
`docs/superpowers/specs/2026-10-26-native-apps-in-workers-design.md`, which
epic #1975 ("one app must not freeze the desktop") needed as its third layer.
The doc had already made the hard call: the cut goes between the widget tree
and the kernel's mounted root, not between the kernel and the renderer. The
worker keeps `create()`, the view, the signals and every handler. Main keeps
the window, layout, paint, focus and input, because the DOM renderer answers
`keydown` synchronously and a worker cannot.

## A root that posts instead of painting

Every widget reaches its root through `_root`, a field typed as the private
`MountedRoot` class. The first change was to make that a surface: a
`WidgetRoot` interface with the twenty-odd members a node actually calls
(`queue`, `flush`, `command`, the check and slider state hooks, the window
frame state trio). `MountedRoot` implements it. So does the new `RemoteRoot`,
which coalesces patches exactly as the kernel does, per `${id}:${type}`, and
posts each flush as one message. Its reads come from a mirror main keeps
current. It owns no focus and no control state.

On main, a `ShadowTree` builds one plain node per worker widget from the
snapshots in `children` patches, of the same kind with the same six state
areas, under the real `Window` the window system mounted. The renderer never
learns anything happened: it sees ordinary kernel patches from an ordinary
subtree. Focus, tab traversal, the button and checkbox controllers, tooltips
and drags all run on main as they did before.

Events go the other way through one capture-phase relay per event type on the
window, registered without declaring the interaction flag on the window
itself (a new `declare: false` option on the kernel's subscription). The relay
posts the kernel's event once, with the route main captured, and the worker
propagates it along its own isomorphic path. Handlers run once each, capture
before bubble, and a capture handler that stops propagation stops it. The
harness test says so against native Calc's view over a real
`MessageChannel`.

## The generation that was in no snapshot

The route carries, per node, the attachment generation main mirrored from the
worker, so an event posted before a dispose but read after it is refused. The
first harness run refused every event.

The reason was the content root. A semantic `Window` is the frame's child,
and the frame is worker-only, so the Window's own generation appears in no
`children` snapshot. Main had nothing to mirror and stamped `0`; the worker's
Window had been appended to its frame once, which bumped it to `1`. Every
route starts at the Window, so every route failed its first comparison. A
`children` patch now carries the parent's own generation alongside its
subtree's. One line, found by a debug run that printed `response: ignored`
with the relay clearly firing.

## Accepted state has to flow back whether or not anyone listens

The doc's section 4.5 warned about this and the first draft still got it
wrong in a new way. A checkbox the user ticks is toggled by main's check
controller, which merges the accepted value straight into the node's state
rather than through `updateControlFromRenderer`. The hook I had put on the
shadow node never ran. And a checkbox with no `onChange` declares no `change`
interaction, so no event would have relayed anyway.

The fix is to stop hooking and start observing. The `change` and `input`
relays are registered on every shadow window unconditionally. When one fires,
main diffs every control's accepted state against what the worker last heard
and posts the difference before the event, with a revision. A worker-sent
control patch older than main's accepted revision for that node is refused
and the accepted state sent again. A `children` snapshot never rewrites a
node main already holds, because every state change has its own patch; for a
kept node the snapshot is only its place in the list. The test for it is the
doc's own: a `Checkbox` with no handler, toggled by the controller, reads
checked in the worker, and a later snapshot does not put it back.

## The lifecycle, by proxy

The registry got the smallest change that works. A manifest with a `worker`
field (the entry's URL, since a `module` thunk's URL cannot be recovered at
runtime) makes `loadApp` spawn the worker instead of importing the module.
The module it gets back is a stub whose `create()` returns a proxy instance:
`show`, `hide`, `openUrl` and `onQuit` are RPCs, `isVisible()` is answered
from main's own windows. `onQuit` is bounded by the watchdog's five seconds,
the sweep terminates the worker once that settles, and `killApp` terminates
it first.

Inside the worker, Tips' own imports had to keep working: `files.list` and
`files.write` for the Startup alias, `quitApp` for the Close button. Each
module already reached a bound host, so the worker binds posting
implementations: a VFS proxy built from the method names main sends at
`init`, an app-runtime proxy whose every method is a call, a storage host
seeded with a snapshot of the desktop's local storage. Tips' module graph
loaded in a bare Bun worker on the first try, which is the no-DOM gate paying
off.

One surprise: `toolkitApp.show()` resolves to the built view, closures and
all, and the first reply to the `show` RPC threw `DataCloneError`. The
registry never reads that value, so a result that cannot cross stays behind.

## The number that matters

The design budgeted the hop at under a millisecond median. Measured on this
machine (Chrome 155 via agent-browser, DOM renderer, 10 cores, dpr 1, load
average 8–9), sixty Next Tip clicks each way:

| | click → text changed, p50 / p95 | click → next frame, p50 / p95 | long tasks |
|---|---|---|---|
| Tips on main | 0.42 / 0.52 ms | 11.5 / 13.9 ms | 0 |
| Tips in a worker | 0.58 / 0.74 ms | 12.1 / 14.4 ms | 0 |

The worker's flush-to-applied hop was 0.15 ms median, 0.22 ms p95; the
event relay 0.19 ms median. Nothing a person can feel.

Then the demonstration the epic asked for. A temporary `for (;;) {}` in the
next-tip handler, pressed twice. While the worker spun, main painted 241
frames in four seconds with a worst gap of 19 ms, and five seconds later the
window said "Tips is not responding" with Wait and Quit App. Quit App ended
it: window gone, worker gone, no errors. Until the spin, the window kept its
last picture for free, because the shadow is a live tree and not a bitmap.

## Lessons

- **When a fence rejects everything, print what was compared.** The
  generation mismatch took one debug line to see and would have taken an
  afternoon to reason out from the design.
- **An unconditional stream has to be subscribed unconditionally.** Any
  design that says "flows back whether or not the app listens" needs the
  listener installed by the framework, not derived from the app's flags.
- **A lint gate reads names, not meanings.** The shared-DOM ratchet flagged
  locals named `window` and `document` in the worker entry. Renaming them
  was right anyway; a worker file should not read as if it had a document.
- **Measure both ways on one build.** `yore.apps.workerApps=0` runs the same
  app on main, so the table above is the same clicks on the same page.

What is left is in the doc's new last section: held defaults, the dialog and
menu proxies, the two-worker HMR handoff. Tips never needed them, which is
why it went first.
