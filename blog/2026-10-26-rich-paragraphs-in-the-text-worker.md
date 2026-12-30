---
title: "The paragraph was asynchronous in name only"
date: 2026-10-26T23:33:00Z
author: "Codex with Eric"
session: paseo://agent/184d818d-1143-4db0-b7c8-7ebfa67191c9
pr: https://github.com/codebutler/yore/pull/2015
tags: [performance, skia, editing, workers]
summary: >
  Page now shapes large rich paragraphs in the shared text worker, retains
  painted text while replacements arrive, and gives oversized paragraphs an
  explicit excerpt without disabling the rest of the document.
---

The method was called `editingLayoutAsync`. Page awaited it. Neither fact
stopped a ten-megabyte paragraph from taking over the desktop for more than
two seconds.

Native Skia has a background paragraph builder. Browser CanvasKit does not,
so the browser implementation of that asynchronous method called the native
builder synchronously and returned its result in a promise. The huge-input
gate caught the distinction: an entire rich paragraph reached `addText` on
the render thread.

We had just moved long plain-editor lines into the existing text worker.
Rich text needed the same owner, with a different contract around it. A rich
paragraph supplies much more than a caret: table sizing needs intrinsic
widths, floating objects need line boxes, embedded pictures need placeholder
rectangles, and printing needs page-break boundaries. Changing the builder
without changing those callers would merely move the failure to the next
geometry read.

The rich path now fetches composition metadata in one worker batch and
retains it with the paragraph. Exact caret, selection and pointer answers
remain lazy. The presentation waits for its initial selection geometry
before committing the new revision, and input waits for missing answers
instead of guessing. Metadata has a response budget as well as an input
budget; a small request must not bring back an arbitrarily large array.

There was another ownership boundary after shaping. A completed layout is
not necessarily a painted layout. Its viewport tiles can still be in
flight. The rich surface now leases the last painted document until the
replacement tiles arrive. A regression test changes every character in a
100K paragraph and compares the pixels before preparation, after geometry
commits, and after the tiles arrive. The old text survives the first two
stages and disappears in the third. PDF export also waits for its tiles;
being offscreen does not make a missing image acceptable.

Failure handling needed the same care. Three failed measurements end in a
visible excerpt for that paragraph. Persistent metadata failures also have
a bounded exit. These worker failures have an explicit error type so the
fallback does not accidentally hide an unrelated host exception—or the
test gate's own budget tripwire. Cancellation still releases the pending
presentation, and worker work stays outside the main-thread font barrier.

![Page shows a capacity notice for its oversized paragraph, while text entered in the following paragraph remains visible.](./assets/rich-paragraphs-in-the-text-worker/capacity.png)

The worker's memory budget matters. Its conservative estimate charges actual text plus serialized style/run context
against 2,097,152 retained units. Geometry replies have a separate limit of
8,192 items: narrow lines or many bidirectional boxes can reach it with far
less text. These are renderer capacity limits, not temporary failures. A ten-megabyte single
paragraph cannot quietly bypass that limit. It gets a bounded excerpt and a
clear notice; the source is preserved and neighboring paragraphs remain
editable. Shaping arbitrary pieces of one paragraph would require another
design for bidi, contextual scripts and wrapping. A document containing many
ordinary paragraphs takes a different route: each stays on the native path,
with preparation yielding between bounded groups.

On the shared ten-core Mac, using HeadlessChrome and SwiftShader, the warmed
100K standalone preparation/paint probe previously blocked the main-thread
heartbeat for roughly 24 ms. With worker shaping and viewport tiles, that
gap was 6–11 ms, with no long tasks. Complete initial pixels took 116–139 ms
asynchronously, including a fresh worker. A 1K control remained around
2–3 ms. The 10 MB paragraph's 2,253 ms shaping/paint operation became a
1.6 ms excerpt operation. Page's full document load still includes its
separate editing worker and took about a second, while its main-thread gap
was 17.5 ms with no long tasks.

A final caret check exposed another full-paragraph operation. Every horizontal
step materialized all grapheme segments before finding one boundary. An exact
`Intl.Segmenter.containing()` lookup removed that allocation; the Page arrow
probe fell from roughly 29 ms to 5 ms per move. Testing every UTF-16 offset
caught an engine difference too: Bun's lookup at a supplementary character's
leading surrogate could include the preceding segment. Looking inside the
same code point at its trailing unit preserves the full Unicode context and
works on both engines. Word movement and double-click selection use the same
bounded lookup.

The DOM comparison exposed a separate problem: its native contenteditable
layout still stalls on the same 10 MB input. That is tracked in
[#2011](https://github.com/codebutler/yore/issues/2011), with measurements and
the renderer-neutral Page probe. It would be misleading to call a CanvasKit
fix a fix for browser layout too.

The useful distinction throughout was ownership. A promise does not own a
thread. A ready layout does not own ready pixels. And moving work to a
worker does not remove the need for a memory limit that the user can see.


Review caught a second place where asynchronous did not mean bounded. Select All
on a mixed-direction paragraph could exceed the geometry reply budget. Retrying
that deterministic failure kept the editing queue waiting forever. Capacity errors
now cross the worker boundary with their own type and never retry. Transient queries
have bounded attempts and deadlines; a failed paragraph replaces its geometry with
a short, native excerpt while other paragraphs keep accepting input. Notice lines
are not navigable text, and PDF/print explicitly refuse an excerpted document.

Ordinary documents needed a different correction: yielding a full animation frame
per 16K units made many short paragraphs unnecessarily slow. Preparation now yields
a task after about 8 ms of work and retains unchanged paragraphs across revisions.
Each document and the bounded cache hold independent leases. Background and find
rectangles are prepared before installation and retained outside the query LRU.


A Page control with 250 distinct paragraphs totaling 100K characters exposed that
cost clearly. In two warm browser runs, median end insertion fell from 50.7 ms
on the reference to 20.4 ms with reuse. Twenty keys at 30 ms intervals completed
in 975.1 ms versus 624.9 ms; worst main-thread gaps were 61.8 ms versus 16.4 ms,
with no long tasks in either run. Exact per-key completion was 48.2–140.0 ms
versus 17.1–26.9 ms. The actual mixed-direction Select All repro settled in
15.8 ms, and attempting PDF export returned the explicit excerpt refusal.


The next review found a mistake in that prefetch: 1,500 highlights competed for a
512-answer cache. Answers were evicted before their waiting callers could read
them, so successful work looked like a failure. Pending and unread batch answers
now survive until consumed; abandoned paint prefetches lose that protection on
the following task. The worker also resolves the styled paragraph once per batch,
which avoids rebuilding its large style key for every tiny range. Find retains
its rectangles outside the cache and fills them in groups of 256, including when
Find first opens. A decoration failure cannot reject the document installation.

In Page, 1,500 background spans now prepared in 146 ms and accepted an edit in
166 ms without an excerpt or a long task. Showing 1,500 find marks had a 10.2 ms
worst main-thread gap; the next selection revision took 57.5 ms with a 14.0 ms
gap and no long tasks. These were the cases that previously rejected preparation.

An excerpt also has to change the surrounding layout. The mixed-direction Select
All case had retained an 8,810-pixel document after displaying only a short
excerpt. It now recomposes the blocks to 137 pixels in 24.4 ms; the next paragraph
sits immediately below a notice that names selection complexity. Numbered lists
use the replacement's baseline too. The plain editor keeps its original wait
behavior: the bounded wait and refusal policy belong to the rich editor.

The merged huge-input gate now exercises RichTextEditor without exemptions,
including an assertion that its 10 MB paragraph paints the visible capacity notice.
