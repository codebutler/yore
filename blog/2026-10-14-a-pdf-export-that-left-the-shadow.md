---
title: "A PDF Export That Left the Shadow"
date: 2026-10-14T14:09:16Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_3eab2a32-a9f6-4769-8153-2268548eaa3d
pr: https://github.com/codebutler/yore/pull/1701
tags: [pdf, browser, page, shadow-dom, html2canvas]
summary: >
  Browser Page's PDF export came out in the wrong fonts with no block
  layout and no pictures. html2canvas flattens shadow roots into its cloned
  document, so the editor's styles stayed behind and the page's leaked in.
  Copying each element's computed style into the clone fixed both.
---

The native Page port compares every export against browser Page. For PDF,
the browser was the side that was wrong. Its export of the exports fixture
showed the heading in the desktop's pixel face, the paragraph in a sans
serif at 18px, the list, quote, code and table squashed into tiny lines, the
word "end" stranded at the foot of the page, and no Clipart cat. Native
Page's export, drawn by Skia, looked like the document.

![Browser Page's PDF export before the fix (left), after it (middle), and
native Page's (right)](assets/a-pdf-export-that-left-the-shadow/before-after-native.png)

## What html2canvas sees

The browser export rasterizes the editor with the vendored html2canvas and
pages the image into jsPDF. html2canvas doesn't paint the live DOM. It
clones the whole document into an iframe and draws the clone. Two things
happen to the editor on the way, because it sits inside a window body's
shadow root:

- html2canvas copies `<style>` elements but not adopted stylesheets, and
  every toolkit stylesheet is adopted.
- It flattens the shadow root's children into the light DOM of the clone,
  so the editor is no longer isolated from the page's stylesheets.

The first explains the missing layout. The second explains the sans serif:
copying the adopted sheets into the clone got the blocks back, but the
paragraphs stayed in Cairo at 18px. A probe of the clone showed `p`
matching a document-level rule meant for another app. In the real page the
shadow root keeps that rule out, and the clone had no shadow root.

## The computed style is the truth

The shadow root's rules can't win in the clone, because the clone no
longer has the boundary those rules depend on. So instead of carrying
rules across, `pdf-raster.ts` carries the result. An `onclone` hook walks
the original subtree and the clone side by side and writes each original
element's computed style inline on its clone. Inline style beats any rule
the page might leak in.

The walk has to follow the clone's structure. html2canvas takes a shadow
root's children in place of the host's, takes a slot's assigned nodes in
place of the slot, leaves out scripts, and inserts its own pseudo-element
nodes and a `<style>` of its own into `<body>`. The path to the editor is
worked out in that flattened tree. The first version didn't account for
the extra `<style>`, so the path landed one element off in the clone, the
copy silently did nothing, and the output was the same broken page as
before. Nothing on the live page is written to during the walk. The
editor's content is a live editing surface, and marking it with
attributes would have looked like edits.

## The missing cat

The Clipart cat stayed blank. The clone's `<img>` had loaded
(`naturalWidth` 150), html2canvas logged "Added image", and it finished
rendering two milliseconds later with nothing drawn. The browser drew the
same loaded image into a canvas without trouble. The fix doesn't depend on
why html2canvas drops it: each loaded image's clone is replaced with a
canvas the browser has drawn the original into at its laid-out size, and
html2canvas draws canvases correctly.

The browser export now matches the native one in face, size, layout and
pictures. The one remaining difference is list markers, which html2canvas
draws itself, close to the text. An 80-paragraph document exports in about
230 ms.

## Lessons

- **A rasterizer that clones the DOM loses the shadow boundary.** Shadow
  styles are encapsulated in both directions, and losing the boundary
  breaks both: the content's own rules stop applying, and the page's rules
  start applying.
- **When rules can't be carried over, carry the computed style.** It is
  what the user actually sees, so it doesn't depend on which selectors
  survive the copy.
- **Make a mapping step fail loudly.** A path that was one element off made
  the whole fix a silent no-op, and only a screenshot showed it. The export
  now refuses with an error if the path doesn't land on an element of the
  right kind.
