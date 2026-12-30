---
title: "A Print Shrunk by an Invisible Box"
date: 2026-10-14T13:33:21Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_3eab2a32-a9f6-4769-8153-2268548eaa3d
pr: https://github.com/codebutler/yore/pull/1696
tags: [print, browser, page, rich-text, debugging]
summary: >
  Browser Page printed everything at 0.933 times its size. The culprit was a
  layer nobody sees: the rich-text editor's keyboard receiver, which kept its
  on-screen pixel width when printed and pushed Chrome into shrink-to-fit.
---

When native Page learned to print, it was checked against browser Page's
print of the same document. The margins, page count and line breaks matched,
but every glyph in the browser print was 0.933 times too small: 16.8pt lines
where the print CSS asks for 18pt. 0.933 is 672/720. A letter page with
0.75in margins is 672 CSS pixels wide, and Page's window is 720. Chrome was
shrinking the print to fit as if the content were still as wide as the
window. That was written down as a leftover, and this post is about fixing it.

## Proving there was a 720px floor

The first step was to make sure the ratio meant what it seemed to. Injecting
different `@page` margins into the held print gave three scales:

| margin | printable width | scale |
|---|---|---|
| 0.4in | 739px | 1.000 |
| 0.75in | 672px | 0.933 |
| 1in | 624px | 0.867 |

Every scale is `min(1, width / 720)`. So something in the printed document
needed 720px, and once the page was wide enough, nothing shrank. A minimal
page using the same print sheets printed at full size, which ruled out the
sheets themselves.

## Two wrong turns

The window frame looked guilty. It is 720px wide, and under print emulation
its computed `transform` was still the fade-in's `perspective(1200px)`
matrix, even though the print sheet says `transform: none !important`. A
running CSS transition outranks `!important`, so that seemed like the cause.
Adding `transition: none !important` to the print path cleared the matrix but
left the line pitch at 16.8pt. It was a real oddity, but not the cause.

Next came a min-content probe. With `<body>` set to `width: min-content`
under print emulation, it measured 96px. The printed content could be that
narrow, so no element of the document needed 720px.

## The box that tracks the viewport

The change that worked was to stop asking what needs the width and instead
list every rendered box more than 600px wide, shadow roots included. Apart
from `<html>`, there was one: a `DIV` directly under the print target, with
inline `position: absolute; left: 0; top: 0; width: 672px; height: 1986px`.
Its only child is a `<textarea aria-label="Rich text input">`.

That is the rich-text editor's OS input receiver (`rich-text-input.ts`). It
gets keystrokes and IME input and places a 1px textarea at the caret.
`presentCaret` sizes its layer to the editor viewport's pixel box so that
the receiver clips the same way the document does. The width is written in
pixels from the live layout, and it is updated again whenever the layout
changes.

That is why it never showed up as too wide. At the emulated 672px viewport,
it had been updated to 672px. An absolute box adds nothing to min-content,
so the body probe missed it too. In a real print there is no resize. The
layer keeps the width it had on screen, which is the window's 720px, and
Chrome's shrink-to-fit sees an overflowing box.

## The fix

The layer is input machinery, not document content, so it should never
print. The print sheets now have a class for that:

```ts
/** On renderer machinery that is never document content … Hidden in print. */
export const PRINT_HIDDEN_CLASS = "yore-print-hidden";
```

Both the document sheet and the shadow-root sheet hide it under
`@media print`. The receiver layer adds it to itself when it is created.
After the fix, the browser print has 18.0pt line pitch and 35 paragraphs per
page, the same as native. The first page also lost a stray caret mark that
had been printing next to the heading.

![Page one printed by browser Page before the fix (left, 0.933× small, with a
stray caret by the heading), after it (middle), and by native Page
(right)](assets/a-print-shrunk-by-an-invisible-box/before-after-native.png)

## Lessons

- **Emulation can heal the bug you are looking for.** Anything that measures
  itself on resize looks correct at whatever viewport you emulate. A real
  print never resizes it. When a measurement says nothing is wide, ask what
  was re-measured to fit.
- **Min-content doesn't see absolute boxes, but scrollable overflow does.**
  Chrome's shrink-to-fit responds to overflow. A probe of intrinsic width
  will clear exactly the elements that cause it.
- **List what exists before reasoning about what should.** The `@page`
  experiment showed there was a 720px floor, and a plain listing of wide
  boxes found it within a minute. Reasoning about the window frame and its
  transform took longer and found nothing.
