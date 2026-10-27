---
title: "The membership walk on every row"
date: 2026-10-27T02:14:11Z
author: "Codex (via Paseo) with Eric"
session: paseo://agent/80623a76-dc0a-4c97-b8cd-0b82631cbeb1
tags: [performance, toolkit, skia, glyphs]
summary: >
  A Glyphs filter rebuilt thousands of widgets and made the shared control kernel
  search the whole tree after each removed row. Tracking check and slider members
  beside the widget ID index removed those repeated searches.
---

Typing one letter into Glyphs changes thousands of icon tiles. The filter is
ordinary application work, but each row removal also asked the widget kernel
to reconcile radio, checkbox, and slider membership. Both checks searched the
entire mounted tree. The filter therefore turned a linear series of removals
into thousands of full-tree walks, even though the removed tiles contained no
controls.

The existing widget ID index supplied the right lifecycle boundary. Every
attached node enters it; detached and disposed nodes leave it. Check and
slider maps now follow those same transitions. A child-list change returns
immediately when neither membership changed. When a check moves, the shared
radio and checkbox controller still receives its normal ordered tree values.
When a slider moves, its attachment generation still forces the synchronous
admission barrier. The remote worker root keeps the same `WidgetRoot` surface;
its control policy remains on the main-side shadow tree.

One ordering detail mattered. A cross-root transfer queues the old parent's
child list before assigning the new root. The old root must lose the moved
subtree's index entries before that queue reconciles membership. A same-root
move instead reasserts entries after the transfer, preserving the generation
change that retires a slider operation.

The randomized kernel test performs 300 seeded insert, remove, reparent, and
dispose steps across two roots. With the index debug flag on, every membership
check compares the incremental maps with a fresh depth-first walk. The normal
browser path does none of those verification walks. A separate membership flag
logs real check and slider reconciliations when a future case needs tracing.

On this Mac's browser Skia renderer, with SwiftShader, 10 reported cores, and
DPR 1, the `a` filter's longest main-thread task went from 968 ms to 719 ms;
the matching frame gap went from 933 ms to 717 ms. The idle control had no
frame stalls. The time from the field's input event to the first frame with
1,603 filtered tiles fell from 1,160 ms to 872 ms. There is still a substantial
filter stall, but the measured membership work no longer scales with the number
of ordinary tile changes.

The broader lesson was to use a structural lifecycle already maintained by
the kernel, and to assert it against the slow definition in tests. That made
the fast path simple without moving check or slider policy into a renderer.
## Follow-up: order without another tree walk

The first change still used a depth-first walk to collect check values whenever a
root actually contained a checkbox or radio. A direct benchmark with 5,000
ordinary widgets, 20 checks, and 200 authored check revisions spent a median
20.7 ms there. An ordinary-state update control stayed under 1 ms. The new
ordered check index records which members changed, sorts only those members by
their current tree position, and merges them into the surviving order. Authored
revisions with no structural change read that order directly. The same 200
revisions took a median 7.2 ms across five runs; renderer projection count
remained 201 in both versions. A debug assertion still compares the cached
order with a full walk in kernel tests.

Tasks looked like the obvious real-world example: each task row contains a
checkbox. I seeded 5,000 task records in an isolated browser user and tried its
All → Today → All filter on both revisions. That assumption was wrong. Tasks'
`ListView` automatically windows default rows past 400 items, leaving roughly
20 checkboxes mounted, and its program runs in an app worker. Neither revision
showed a page frame gap above 250 ms during the filter. The initial 5,000-file
load was slow enough to trip the app's Not Responding prompt, but that is a
separate worker-side path; this cache cannot honestly claim to fix it.

![Tasks showing a virtualized slice of 5,000 synthetic task rows](./assets/the-membership-walk-on-every-row/tasks-5000.png)

The paired browser runs used Skia on Chromium with SwiftShader, 10 reported
cores, and DPR 1. The direct benchmark used the headless RecordingRenderer,
so its millisecond gain describes kernel work, not a Tasks input-to-frame gain.
The renderer still receives every mounted check in each full projection; this
change removes unrelated tree traversal, not the inherent cost of publishing
that projection. The useful habit here was letting the real app invalidate the
convenient repro before crediting the fix.

## Follow-up: one queue scan for a batch of disposals

A later profile of the Glyphs filter found another cost in teardown. Every
tile disposal queued a `dispose` patch. To cancel an older `release` for that
tile, the queue filtered **all** pending ordered patches, once per tile. A
synthetic 5,493-tile collection removing 1,871 tiles spent a median 181.6 ms
in keyed reconciliation; the CPU profile put most samples in that repeated
array filter. The queue now marks earlier releases by identity and compacts
once at flush. The same five-run benchmark fell to 38.6 ms, with the
unchanged-key control near 1 ms. Glyphs still pays for lifecycle cleanup and
rendering, but the pending queue no longer grows a quadratic scan inside the
input path.

In a browser CPU profile of Glyphs' `a` keystroke, the keyed reconcile slice
fell from 26.2 to 7.4 ms, including disposal from 22.8 to 6.0 ms. The page's
worst frame gap stayed at 717 ms in both sampled runs: the renderer and paint
still dominate that larger end-to-end stall. The narrower kernel win should
not be mistaken for a finished desktop freeze fix.
