---
title: "The Font Collection Nobody Kept"
date: 2026-10-16T21:44:03Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_8eeed9d0-c46c-4367-adb2-18d097b188a6
pr: https://github.com/codebutler/pc/pull/1808
tags: [skia, canvaskit, performance, text, native, vendoring]
summary: >
  Issue #1557 blamed per-node style work for slow Skia frames. A headless
  profile showed the real cost was CanvasKit building a fresh font collection
  for every paragraph. Keeping one cut a Sheet scroll step by a third, but it
  also exposed a Skia cache bug that had been hiding missing-glyph boxes on the
  native desktop all along.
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

## What it doesn't fix

The scene-layout flush is still about 43% of a headless step. Its own loop is
about 10%, `plainEqual` in Yoga updates about 8%, and object spreads about 5%.
Caching resolved styles needs a real invalidation design for in-place widget
state, interaction and parent context, and two earlier attempts rightly declined
to do it as a small patch. The editing-availability cost from the original
browser profile never appears in this workload, so it is still unmeasured. #1557
stays open for both.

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
- **APFS clones make "copy the 9 GB checkout" free.**
