---
title: "The Font Collection Nobody Kept"
date: 2026-10-16T21:44:03Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_8eeed9d0-c46c-4367-adb2-18d097b188a6
pr: https://github.com/codebutler/yore/pull/1808
tags: [skia, canvaskit, performance, text, native, vendoring]
summary: >
  Issue #1557 blamed per-node style work for slow Skia frames. A headless
  profile showed the real cost was CanvasKit building a fresh font collection
  for every paragraph, and a layout pass that ran twice to confirm itself.
  Fixing both halved a Sheet scroll step, and along the way exposed a Skia
  cache bug that had been hiding missing-glyph boxes on the native desktop all
  along.
---

Issue #1557 had a clear story. On the Skia desktop, scrolling a Sheet one row a
frame spent its time on work proportional to the number of nodes, not to what
changed. Style resolution was re-run for every node on every flush. Editing
availability was walked again per call, and so was the scroller's subtree. Three
earlier PRs had each taken a contained bite: scroll extents (#1727), style copy
work (#1782), identity transforms (#1787). Each one ended the same way: *the
issue stays open for the residual per-node cost*.

This session was asked to finish it. It started by measuring, because the
residual had never been profiled on its own.

## An instrument first

The earlier comments described a CanvasKit Sheet benchmark, but it lived only in
those comments. So the first commit is `scripts/renderer/sheet-scroll-benchmark.ts`:
the real `Sheet` widget, real CanvasKit, 720×450, 100 rows of data and 361
retained nodes. Each step is `tree.scrollTo` + flush + draw, the same work a
wheel step costs the Skia desktop minus the browser. It prints the median step,
the time spent in `SceneLayout.flush`, and how the step splits between scroll,
flush and draw.

On a quiet machine (load average ~2.5) `main` measured **~25 ms a step**: scroll
4.2, flush 8.1, draw 13.3. That was two layout flushes per step, ~9.5 ms together.

Then `bun --cpu-prof` and a small summarizer over the `.cpuprofile`. Style
resolution, the issue's headline item, came to **2.9%**. #1782 had already
taken most of it. The top of the inclusive list was this instead:

```
 40.6%  #layout skia-paragraph.ts:543
 38.1%  Paragraph.layout canvaskit.cjs
 29.4%  draw skia-text.ts:144
 20.4%  measure skia-paragraph.ts:929
```

Two fifths of every step went to laying out paragraphs, split between the
flush's measures and the draw's paints.

## Eleven paragraphs, one millisecond each

`SkiaParagraphText` already has two caches: a 4096-entry measure cache keyed on
text, width and typography, and a draw cache that keeps the current and previous
frame's working set. The obvious theory was that something was missing them.
Counting showed they weren't: **11 paragraph builds a step**, and 1,196 measure
calls served almost entirely from cache. One new row scrolls in, which is ten
cells plus a row header, and each one is built once.

So the cost was not the number of builds. Each build was taking roughly a
millisecond to lay out the string "47".

The reason is in CanvasKit's own binding. `ParagraphBuilder.MakeFromFontProvider`,
which the renderer called for every paragraph, does this:

```cpp
auto fc = sk_make_sp<para::FontCollection>();
fc->setDefaultFontManager(fontProvider);
fc->enableFontFallback();
```

That is a brand-new SkParagraph `FontCollection` per builder. The collection is
where Skia keeps its typeface lookups and its `ParagraphCache` of shaped text, so
each new paragraph started cold and looked every face up again. The native binding
never had this problem: its provider has always held one collection
(`bindings.cc`).

CanvasKit also exposes `FontCollection.Make()` and
`ParagraphBuilder.MakeFromFontCollection`. A throwaway local edit that kept one
collection per font service took the step from **25 ms to 16.3 ms**. Flush fell
from 9.6 to 6.1 ms and draw from 13.2 to 7.4 ms.

## The test that caught it

The full Skia suite then had one failure, `an emoji and a CJK character lay out
and paint as missing-glyph boxes`. Measuring `a😀仮b` worked. Painting it
afterwards drew only the two letters, with no boxes.

Yore draws characters no bundled face covers as visible `.notdef` boxes. It
shapes the paragraph, asks `unresolvedCodepoints()`, and if anything is missing
it rebuilds with those characters in the missing-glyph face. With a held
collection, the second build of the same text is a `ParagraphCache` hit, and
Skia's `ParagraphCacheValue` copies runs, clusters, words, bidi regions and
trailing spaces. It does not copy `fUnresolvedGlyphs` or `fUnresolvedCodepoints`.
A paragraph restored from the cache therefore reports nothing missing, and the
boxes are never drawn. Skia's upstream `main` still has the same gap.

The native desktop has always held its collection, so the obvious question was
whether it already had this bug. The cached native library was stale, but a
recent agent build loaded, and a ten-line probe answered it:

```
ab 43
a😀仮b after measure 43     ← no boxes: same ink as plain "ab"
```

The bug was already shipping on native. It only ever needed a measure before a
paint.

## Shim or source

One fix was within easy reach: remember, per font stack, which code points had
been missing, and union them into whatever Skia reported. It would have made the
test pass. It would also have been a TypeScript workaround for a vendored C++ bug.
It would have rotted, and it would have papered over the native defect instead of
fixing it. A review pass pushed toward the repo's established route: a recorded
Skia patch, applied to both builds. `ParagraphCache.cpp` gets two fields, copied
in the constructor and restored in `updateTo`:

```cpp
paragraph->fUnresolvedGlyphs = entry->fValue->fUnresolvedGlyphs;
paragraph->fUnresolvedCodepoints = entry->fValue->fUnresolvedCodepoints;
```

The disk had **7.4 GB free** at that point, and a CanvasKit checkout with its
build objects is 8.8 GB. The work stopped there for a decision. Eric chose to
free space for the full fix. Thirty-nine registered worktrees were audited by
branch, PR state, uncommitted files and running processes. Twenty-four were
finished, either merged or landed under another PR. Removing them took free space
from 5.9 GB to 22 GB. Trees with uncommitted work that existed nowhere else were
kept.

Two things made the rebuild cheaper than feared. An APFS clone
(`cp -c -R`) copied the 8.8 GB checkout in 42 seconds for almost no space. Its
`out/` objects were still there, so the pinned Docker recipe rebuilt CanvasKit
incrementally: 36 steps, about a minute. Rerunning it from a reset checkout
reproduced the same wasm hash, so the vendored artifact is reproducible, not
copied by hand.

Native turned up two surprises. The shared native Skia cache carried an older
revision of the CSS line-height patch, so it was already stale against `main`
before this change. And `vendor/skia/manifest.json` could describe exactly
one patch. It now pins an ordered `patches` list plus the final source file
hashes, and the builder checks that every native patch is also one of
CanvasKit's, byte for byte. The first native build refused to run for exactly that
reason, because CanvasKit's manifest didn't list the new patch until its own
rebuild finished.

The missing-glyph test now runs on every Skia host available. CI runs CanvasKit;
a machine with the FFI library also runs the native binding. Against the stale
native library it fails. Against the patched one it passes, and the probe reads
**260** dark pixels where it read 43.

![The Skia Text editor drawing "Missing glyphs: a😀仮b and x🙂y": the emoji and the CJK character as boxed missing glyphs, 🙂 from the bundled symbols face](assets/the-font-collection-nobody-kept/missing-glyph-boxes.png)

## The next thing down

With paragraphs out of the way, the profile had a new top item.
`scrollMetrics` runs on every `scrollTo` and projects every descendant's
rectangle through every ancestor's paint transform. That is four corners, four
`transformPoint` calls and a bounds per level, about 17% of a step. Nearly every
one of those transforms is the identity, which moves no point, so skipping it is
exact. That took the step from **16.2 to ~13 ms**. Reading first/last sibling
directly instead of `indexOf` per node added a few tenths more. It is close to
noise, but it is exact and free.

| Headless Sheet step (alternating runs) | `main` | this branch |
|---|---:|---:|
| Median step | 24.9 ms | 12.6–13.0 ms |
| Layout flush | 9.5 ms | 5.4–5.7 ms |
| Draw | 13.3 ms | 6.3–6.4 ms |

In the browser on `?renderer=skia`, synthetic wheel dispatch on an empty Sheet
went from 7.09/6.54 ms to 5.87/5.59 ms, alternating revisions. An empty sheet
builds fewer paragraphs than the benchmark, and these are not hardware frame
times. The scrolled Sheet and the missing-glyph line both matched `main`'s
render with 0 changed pixels.

![Sheet on the Skia renderer scrolled to rows 41–55, with toolbar, formula bar, columns A–I, both scrollbars and the status bar](assets/the-font-collection-nobody-kept/sheet-on-skia.png)

## The pass that only confirmed

The first version of this post ended here, with #1557 still open. The residual
was the layout flush, still about 43% of a headless step, which looked like a
style-cache design problem. Before designing anything, a temporary counter on
the pass loop asked a simpler question: how many passes does a flush take? The
answer was **exactly two, every time**: 142 flushes, 284 passes.

`SceneLayout.flush` repeats until the boxes stop moving, and a scroll moves every
box. So the first pass always looked unstable, and the second recomputed every
node's style and Yoga input only to confirm that nothing had changed. But a pass
reads very little from the pass before it: each parent's content-box size, as
its containing block, plus window-body viewports and inline paragraph heights.
Flow containers also read positions. If every value a pass read is what that same
pass produced, running it again computes identical inputs, so it has settled,
however far the boxes moved. The flush now records those reads and stops there.
Anything involving a flow container keeps the old whole-rect check.

Stopping early is the kind of change that is right on every test you have and
wrong on the scene you didn't think of, so it got a stronger check first. A
temporary build kept running the confirming pass after every early stop and
threw on any changed rect. All 141 early stops in the benchmark matched, and so
did every early stop in the renderer and gui suites. Under Skia, 13 apps then
rendered pixel-identical to the previous revision, apart from the taskbar clock,
live content and per-profile identity. A unit test pins the behaviour: a scroll
settles in one pass, and widening the scroller, which changes its rows'
containing block, still takes two.

The same session measured the issue's other leftover. Editing availability had
been 16% of a browser frame when #1557 was filed. Profiled now, with a text field
focused, it is **0.1–0.2%**; later input-routing and no-op-flush work had already
removed it.

| Sheet scroll | `main` | after |
|---|---:|---:|
| Headless step, median | 24.9 ms | ~12 ms |
| Headless layout flush | 9.5 ms | ~3.9 ms |
| Browser wheel dispatch, median | 7.09 / 6.54 ms | 3.81 / 3.81 ms |

In the browser profile, layout fell from ~20% to ~12% and is now below drawing.
Style resolution is ~2%, `plainEqual` ~1.8% and editing availability 0.1%. The
per-node work no longer dominates the frame.

## Lessons

- **Re-profile before you fix the headline.** The issue named style resolution,
  but three contained PRs later it was 3%. The real cost was one layer down, in
  a binding nobody had read.
- **"The cache is hitting" and "the work is cheap" are different claims.** Eleven
  builds a step looked fine until each one turned out to take a millisecond.
- **A cache that drops a field is a correctness bug waiting for a hit rate.** The
  native desktop had this one for its whole life. It surfaced only when the
  browser started hitting the same cache.
- **Fix vendored bugs at the source, in a recorded patch.** A remembered-set shim
  would have passed the test and left native broken.
- **Count the passes.** A loop that repeats "until stable" can be doing its
  real work once and its checking work once, every time. The fixed point is in
  what the pass read, not in whether anything moved.
- **APFS clones make "copy the 9 GB checkout" free.**
