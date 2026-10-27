---
title: "Glyphs in a worker, and the message storm"
date: 2026-10-27T03:20:00Z
author: "Claude (Claude Code) with Eric"
session: paseo://agent/43ddd54a-9ad0-4201-a299-340a325e69ee
tags: [workers, widget-kernel, apps, performance, glyphs]
summary: >
  The second app to run off the main thread has 2,477 tiles, a lazy grid and
  an intersection observer per tile. Its first run in a worker produced five
  thousand messages in three seconds and a hop of nearly a second. The fix
  was one task boundary, and finding it meant learning where the browser
  runs a microtask checkpoint.
---

Tip of the Day was the first app to run in a worker. It has one heading, one
paragraph, one checkbox and two buttons, and a click costs the hop a
fraction of a millisecond. Glyphs was chosen as the second app because it is
the opposite shape: a grid of 2,477 icon tiles under a filter box and a set
sidebar, each tile loading its image only when it scrolls into view and
releasing it when it leaves. If the worker split had a cost that scaled with
the tree, Glyphs would show it.

It did, though not where I expected.

## Five thousand messages

The migration itself began with the manifest's `worker:` entry URL and one
change in the view. Glyphs' keyboard navigation had measured the grid's
width to work out how many columns it has; the view now keeps that width
from its own resize samples. The first worker measure implementation used a
rect mirror. Review found that its first read returned zero mid-gesture,
which snapped a 159 px sidebar to its 120 px minimum when dragged by 10 px.
The finished path makes a bounded synchronous read of the live main-thread
shadow. The same drag now lands at 169 px; it does not install a resize
subscription the widget never asked for. Glyphs stays opt-in while its Skia
click budget remains open.

Then I opened the window. It painted, and it was correct, and the
instrument said this:

```
messagesIn 4976   hops 512   hopMedian 939 ms   flushMs 777
```

Five thousand messages in three seconds, and a reply that waited almost a
second to be applied. The desktop was not frozen, which is the whole point
of the worker, but the app was unusable.

The per-kind counters I added to the instrument for this (they are in
`yoreAppWorkers.dump()` now, in and out) made the shape obvious:

```
out: events 2484   ack 2480
in:  patches 2480  ack 2485
```

One relayed event, one patches batch, one ack each way, two and a half
thousand times. Every tile has an intersection observer. When the window
opens, every observer fires once, and about five times more as the first
images land and the layout settles. Main relayed each visibility event as
its own message; the worker delivered it, ran the handler (set the mask),
flushed, and posted a one-patch batch; main applied it and acked. The
protocol was doing exactly what it said. It was just doing it one event at
a time.

## The microtask that was not a batch

The fix is obviously to send a task's events together and let the worker
flush once. I wrote it: push each relayed event into a list, schedule a
microtask to post the list, and have the worker deliver every event in the
message before one flush. The harness test passed. The browser said:

```
out: events 2484
```

Nothing had changed. The microtask was running after every single event.

I knew why about a minute after I stopped assuming. The HTML spec runs a
microtask checkpoint after *every callback*, not after every task: "clean
up after running script" happens each time the JavaScript stack empties.
One task delivers the intersection observer notifications, but each
observer's callback is its own invocation, so my microtask ran between
tile 1's callback and tile 2's. `queueMicrotask` is a batch boundary for
work that happens inside one callback. It is not one for work that spans
callbacks in one task, which is what every "N observers fire" situation is.

What spans the callbacks is a task boundary. A `setTimeout(0)` is one, but
it is clamped and it sits behind timers. A message port's task is neither:
post to it and the callback runs as the next task, after the current one
has run every callback it still has. So the shadow tree now batches at a
port:

```ts
const afterTask = (() => {
  let channel: MessageChannel | null = null;
  const queue: Array<() => void> = [];
  return (fn: () => void): void => {
    queue.push(fn);
    if (queue.length > 1) return;
    channel ??= new MessageChannel();
    channel.port1.onmessage = () => { for (const run of queue.splice(0)) run(); };
    channel.port2.postMessage(null);
  };
})();
```

With that, opening Glyphs is:

```
messagesIn 18   events 4   patches 4
```

Four event messages, one of them carrying hundreds of visibility entries.
A press still goes out in its own message a task later, which is tens of
microseconds, so nothing interactive paid for it.

## What the hop cost in the first run

Same page, forty synthetic tile clicks (press → the tile's `selected` state
flips in main's tree) and twenty page scrolls (scroll-to → every tile now in
view carries its mask), Glyphs in its worker against the control with the
app on main. Chrome 155 via agent-browser, 10 cores, dpr 1, load average
10–18 because CI shares this machine. This was before the incremental Skia
layout change in #2021.

| renderer | app on | click → change p50 / p95 | scroll → hydrated p50 / p95 | hop p50 / p95 |
|---|---|---|---|---|
| DOM | main | 11.0 / 13.7 ms | 622 / 970 ms | — |
| DOM | worker | 12.1 / 27.8 ms | 519 / 930 ms | 1.5 / 115 ms |
| Skia | main | 100 / 116 ms | 333 / 555 ms | — |
| Skia | worker | 216 / 236 ms | 629 / 1507 ms | 49 / 413 ms |

On the DOM renderer the worker costs a millisecond at the median. The p95
is the hydration apply: a page of 156 tiles landing as one batch takes main
up to 133 ms to apply, and a click whose reply lands behind one waits. On
main the same work happens, spread across the observer callbacks in the
same task, so the control's long tasks are the same count and nearly the
same length (99 at up to 94 ms, against 93 at up to 146).

Skia is a different story, and it is the story the last post told with a
scene twenty times larger. A tile click on Skia with Glyphs on main already
costs 100 ms: the selection change relays out the whole 2,477-node window
synchronously inside the apply. In the worker that cost is paid twice. The
press invalidates the window and schedules a frame; the frame draws 2,477
tiles, about 40 ms; the worker's reply arrives a millisecond after the
press and waits the frame out (queue wait 41 ms median); then the apply
pays the full relayout again (worst apply 98 ms). Neither half is the
protocol. Both are the two levers the previous post named, a press frame
the reply waits for and a synchronous full relayout per apply, and the
scene size is what turns 2 ms into 115.

I rebased onto #2021 before opening the PR and repeated the control on both
renderers. With 20 clicks and five page scrolls per mode, host load 16–34,
Chrome 155, 10 cores, dpr 1 and SwiftShader, the click medians were 12.3 ms
on DOM main and 23.6 ms in its worker; on Skia, 79.3 ms on main and 118.1 ms
in its worker. The worker hop medians were 2.6 ms on DOM and 43.7 ms on Skia,
with 2.1 and 37.1 ms respectively spent waiting in main's queue. The longest
main tasks were 95 / 161 ms on DOM main / worker and 209 / 77 ms on Skia;
the worst timer-heartbeat gaps were 530 / 700 and 784 / 618 ms. Those gaps
exceed the long tasks, so the loaded host is adding scheduling noise. The
earlier DOM pairs were within a millisecond at the median; this single new
pair was not. The incremental layout reduced the Skia control's time, but
the worker remains outside the interaction budget. The old full-relayout
explanation is historical now; the queue wait is still measured, and the
current renderer cost needs its own attribution.

The follow-up used an exact setter probe instead of a nested `setTimeout(0)`
poll. That timer had made asynchronous updates look several milliseconds
slower than they were; Tips on Skia measured 1.70 ms worker against 1.09 ms
main at the median. Glyphs still had a real large-scene cost. In adjacent
Skia worker/main controls, 20 tile clicks updated in 115–143 ms median in
the worker versus 40–62 ms on main (Chrome 155, SwiftShader, 10 cores, dpr 1,
host load about 16–19). A second probe wrapped the renderer's actual
`drawSurface` and the shadow's actual `apply`: the press caused a full
2,477-tile presentation before the selected patch applied. That pre-update
drawing occupied 59–61 ms median in two runs; the selected patch itself
applied in 6–7 ms, while the worker's event delivery hop was about 1.3 ms.
The worker patch waited in main's queue for about 36 ms in those runs. That
is the previously unexplained 37 ms: a reply waiting behind the first Skia
paint, rather than time spent crossing the worker channel. In a third run
the reply was posted after that paint, so measured queue wait fell below
1 ms, but the click still took 55 ms longer than main. I tested the frame
explanation directly with a temporary probe that withheld the press frame
until the selected patch arrived: normal 107.22 ms median became 72.44 ms,
then 71.93 ms on a second withheld run. The probe skipped the whole desktop
frame and is not a production fix; a slow worker could hold unrelated
windows. It did prove the first frame is the main lever. A bounded way to
reuse just the worker window's previous picture, plus phase measurements of
the remaining roughly 72 ms absolute click latency, is the next step. The
held ABA sequence had no main control, so it does not quantify added latency. Ordinary Glyphs
launches stay on main until the strict budget passes.

## The freeze, again

The demonstration is the same as last time, with a bigger app: a
`for (;;) {}` at the top of the tile click handler, not committed. Click a
tile and the worker spins forever. The desktop keeps drawing, the window
can be dragged, every other app answers. After the five-second budget the
window reads "Glyphs (Not Responding)" with the window system's one prompt
over it, and Quit App removes the window and terminates the worker with no
page errors. The first two attempts at this demo clicked the boot curtain
instead of a tile, because the page had not finished booting, and reported
a perfectly healthy worker. A demo that passes vacuously looks exactly like
one that passes.

## Lessons

- **A microtask is a boundary inside a callback, not inside a task.** The
  browser checkpoints after every callback. Batching across observers,
  listeners or resolved promises that fire in one task needs a task
  boundary, and a message port is the cheap one.
- **Count by kind before you read a trace.** Four numbers in the dump said
  what two thousand console lines could not fit.
- **A measured cost belongs to its baseline.** The first Skia run exposed a
  frame and full relayout cost. #2021 changed that layout path before this PR
  opened, so its cause needs remeasuring even though the remaining latency is
  still visible.
- **Check what you clicked.** `elementFromPoint` returning `.boot-curtain`
  is the difference between a demo and a tautology.
