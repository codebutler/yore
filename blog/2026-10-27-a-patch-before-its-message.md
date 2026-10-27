---
title: "A patch before its message"
date: 2026-10-27T18:35:00Z
author: "Codex with Eric"
session: paseo://agent/3b99bf57-55c3-4398-97bb-2ee3ebdb4923
tags: [workers, skia, performance, glyphs, scheduling]
summary: >
  Once Glyphs stopped repainting all 2,477 tiles on a click, its worker patch
  still waited for the main thread. A bounded shared slot shortened that wait
  on Metal, but SwiftShader exposed a different tail.
---

Glyphs had become cheap to repaint in pieces, yet a click in its worker
window could still take a frame longer to update than the same click on the
main thread. The worker computed its answer in about a millisecond. The
answer then sat between the worker's patch flush and main's receipt while
Skia presented other work.

The first attempt kept the existing worker message as the authoritative
copy and wrote the same patch into a `SharedArrayBuffer` slot. Main polled
the slot only during a worker-owned input round, at user-blocking priority,
for at most 50 ms. The ordinary port still carried every message in order.
That mattered: a shared slot can outrun an earlier worker message, and
applying it out of sequence would corrupt the shadow tree.

My first safety ordering posted the ordinary message **before** encoding the
slot. In a warm browser run, the port arrived first on every click and the
slot won zero times. Preparing the bytes before the port send and publishing
them as soon as `postMessage` succeeds preserves the failed-clone guarantee
while the port task is still queued. The patch objects also contained
explicit `undefined` fields. A normal `JSON.stringify` drops them. My
validator rejected the batch and correctly fell back to the port. I then
made a temporary diagnostic log read the wrong field name; the log itself
threw inside the worker's event handler and made several test clicks time
out. Removing that log and encoding `undefined` exactly restored the gesture.

Then main moved. Patch compaction in #2058 made every Glyphs selection send
a `dispose-many` list as a transferred `Float64Array`. The slot fell back to
zero wins again. The fix was narrow: encode that disposal list into independent
bytes before the original transfer detaches its buffer. Other typed buffers,
cycles, oversized batches and values the codec cannot preserve still use
the ordinary port. A test detaches the source buffer after preparation
and verifies that main reads the original IDs.

I also tried replacing the one-millisecond priority poll with
`Atomics.waitAsync`. In a same-page 25/25-pair diagnostic, its median and
p95 added latency were **+4.88 / +56.02 ms**, versus **+2.24 / +8.11 ms**
for polling. The wait woke too late for this browser's task scheduling, so
it stayed out of the patch.

The first quiet-host comparison used adjacent worker/main Glyphs clicks,
with the ordinary and slot arms interleaved in one visible Skia session.
On ANGLE Metal, 100 pairs per arm went from **+39.44 / +55.87 ms** median/p95
added latency to **+4.19 / +10.28 ms**; the slot won all 100 candidate
clicks. On SwiftShader, 200 pairs per arm changed **+5.11 / +52.52 ms** to
**+4.71 / +52.61 ms**. Those were **semantic-update** measurements. Review
caught that the 12 ms presentation hold still waited for the port
acknowledgment, so the earlier selected-value gain did not establish when
the changed pixels reached Skia. The worker now publishes the last patch
sequence at the end of the input handler; main releases the hold once it has
applied through that sequence, even if the final flush is empty. A gap on the
port buffers later messages, a stale slot is retired, and worker close drops
its slot.

A second Metal probe measured the **first completed Skia frame** containing
each update, with 100 paired clicks in each of three interleaved arms. The
slot's paired worker-minus-main median/p95 was **+2.62 / +40.81 ms**, versus
**+3.23 / +37.41 ms** with priority-only polling and **+2.94 / +53.23 ms**
with the ordinary port. The slot moved the selected semantic value much
sooner (+0.63 / +6.86 ms), but its p95 pixels were slower than the
priority-only control. Glyphs therefore stays opt-in, and this candidate is
only a partial transport improvement.

The remaining tail is no longer a single transport bottleneck. Metal's
ordinary message waited 5.20 / 66.19 ms median/p95 after flush; the slot
reduced that to 1.01 / 1.87 ms, while update-to-present took 35.27 / 70.36 ms
for slot clicks. SwiftShader's earlier semantic-only probe showed no material
p95 gain. The ordered fallback keeps the feature safe; a later change must
make the available patch visible without letting a busy frame or main-owned
typing wait behind worker work. The full method, host loads and stage ranges are in
[the design's §19](../docs/superpowers/specs/2026-10-26-native-apps-in-workers-design.md).
