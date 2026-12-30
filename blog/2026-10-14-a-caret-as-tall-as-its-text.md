---
title: "A Caret as Tall as Its Text"
date: 2026-10-14T13:46:51Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_3eab2a32-a9f6-4769-8153-2268548eaa3d
pr: https://github.com/codebutler/yore/pull/1699
tags: [skia, native, page, rich-text, caret]
summary: >
  Native Page drew its caret as tall as the line, so beside a 90px FancyText
  it was a 120px bar. Chromium draws the text's own height. The fix narrows
  only the caret that is drawn, and leaves the line box to navigation.
---

Put a FancyText in a paragraph in native Page and click into the words next
to it, and the caret ran from the top of the line to the bottom: 120 pixels,
crossing the text above and below. In browser Page the same caret is 15
pixels, the height of the text it is in. This had been listed as a known gap
since objects first worked natively. This post covers closing it.

![Native Page's caret before the fix (left, the whole 120px line) and after
it (right, the text's height)](assets/a-caret-as-tall-as-its-text/before-after.png)

## Measuring both sides first

The browser half is a collapsed DOM range per text node in
`docs/repros/page-blocks.mjs`'s objects fixture. On the line with the object,
every caret is 15px tall with its top at 67.13 in the editor. On the plain
line below, it is 15px with its top at 139. A temporary native probe set the
selection at each offset and read the editor's reported caret. On the
object's line it gave a top of 16 and a height of 120. On the plain line it
gave 136 and 21.

So the gap wasn't only about tall objects. On every line the native caret
was the line box, and the object just made that obvious. SkParagraph's
`getRectsForRange` with `RectHeightStyle.Max` returns the whole line's
height, and the caret came from that rect.

## Narrow the caret that is drawn, nothing else

The obvious change would be to switch the caret to `RectHeightStyle.Tight`
everywhere. But the rich document also uses the caret rect as a line.
Vertical navigation finds the paragraph above or below by comparing against
it. Selecting across an empty paragraph adds that paragraph's caret rect as
its highlight. Changing what "caret" means would have reached both.

So the shaped paragraph's `caret` gained a third argument, `text`, which
narrows the line-box caret to the `Tight` rect of the character the caret
belongs to. Objects need one extra rule. A caret right before a FancyText
belongs to the object's placeholder, and its tight rect is the object's
90px. So when the caret's own neighbour is an object, the other neighbour's
text decides, as long as it is on the same line. If an object has no text
on either side, the caret uses the object's own box. Only the drawn caret,
the caret the surface reports (to IME placement and accessibility) and the
drag-and-drop caret ask for `text`.

Native now draws 15.5px at 66.66 on the object's line and at 138.52 on the
next. The half-pixel difference is font metrics: Chromium rounds ascent and
descent, and SkParagraph keeps the fractions. The objects journey in
`page-blocks-gpu.test.ts` now checks both lines, plus the offset right
before the object, against Chromium within 0.6px.

## Lessons

- **Measure the plain case next to the reported one.** The bug was reported
  against tall objects, but it was on every line.
- **A rect can have more than one job.** The caret rect was also the
  navigation code's idea of the line. Adding a parameter for the one use that
  changes kept the other uses as they were.
