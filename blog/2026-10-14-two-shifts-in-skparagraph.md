---
title: "Two Shifts in SkParagraph"
date: 2026-10-14T13:22:53Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_3eab2a32-a9f6-4769-8153-2268548eaa3d
pr: https://github.com/codebutler/yore/pull/1695
tags: [skia, canvaskit, native, text, page]
summary: >
  Native Page drew every line 0.21px right of Chromium, and a line with a
  superscript was nearly 10px too tall. Both came from SkParagraph's
  defaults. One patch, shared by the native Skia build and the browser's
  CanvasKit, fixes both under the CSS metric policy.
---

Two numbers had been sitting in the Page-on-Skia notes for a week, each
pinned by a test written to fail the day it was fixed.

- **0.21 px.** Every line of native Page started 0.21 px right of where
  Chromium starts it. SkParagraph's `TextLine` shifts each line by half the
  paragraph's letter spacing, and Page inherits 0.42 px of letter spacing
  from the window's type. The source admits it: `// TODO: This is the fix
  for flutter. Must be removed...`.
- **9.5 px.** A line holding a subscript or superscript came out 36.5 px
  tall where Chromium makes it 26.95 px, and pushed everything under it
  down. `Run::calculateMetrics` adds the run's baseline shift to its
  corrected ascent and descent, and `correctAscent()` adds it again on read.

Neither is a bug for SkParagraph's original users, Flutter included, so
deleting the lines outright would have been the wrong patch. The repository
already carries one reviewed Skia patch, `css-line-height.patch`, with a
clear rule: callers that opt into the *CSS metric policy* (`cssMetrics`, or
an absolute `cssLineHeight`) get CSS's geometry, and everyone else keeps
SkParagraph's. Both fixes went under that rule. A CSS-policy paragraph skips
the half-letter-spacing shift, and a CSS-policy run counts its baseline
shift once. Each fix is a few lines; the patch grew by 12.

The work was rebuilding, twice, from one patch. The browser's canvas mode
runs on CanvasKit, and the native desktop runs on compiled Skia. Eric's
ruling was that they share the patch so the two stay identical.

- **CanvasKit.** `vendor/canvaskit/build-source.sh` checks the pinned Skia
  commit and the patch hashes, then compiles inside the pinned Emscripten
  image. On an arm64 Mac the image runs under amd64 emulation: 1,824 compile
  steps took 19 minutes. The script's last step then refused to write
  anything, because the WASM no longer matched its pinned hash. That is the
  pin doing its job, and it has to be updated deliberately. The JavaScript
  loader and the TypeScript declarations came out byte-identical; only the
  WASM changed.
- **Native Skia.** The native build at first refused to start: it checks
  that the browser build's manifest records the same patch, so CanvasKit has
  to come first. After that, the rebuild recompiled two files and relinked
  one library, in 3 seconds.

Then the pinned tests failed exactly where they were meant to. The first
caret moved from `left + 20.21` to `left + 20`, which is the content edge,
where Chromium puts it. All 17 of Page's caret probes landed within 0.41 px
of Chromium's, including the line with the sub- and superscripts. The lines
below it, which had been 9.5 px low, came out 0.03 px off. The test's
special case for "lines after the superscript" is gone. One offset remains:
a second table column's text sits 0.42 px right. That is the letter spacing
each column's measured width carries, a separate effect the notes already
name.

![Before: the line with x₂ and x² is taller, and "Indented paragraph" sits lower.](assets/two-shifts-skparagraph/before.png)

![After: that line has ordinary spacing, as in browser Page.](assets/two-shifts-skparagraph/after.png)

The renderer's 1,670 tests and the CanvasKit paragraph tests pass, so no
other caller's geometry moved. That's the reason to put a fix behind an
opt-in policy rather than change the default.
