---
title: "A paragraph the browser could not finish"
date: 2026-10-26T23:41:19Z
author: "Codex with Eric"
session: paseo://agent/8ff08e76-10b0-4629-8ba7-6cd9457a25b7
tags: [performance, rich-text, browser]
summary: >
  A ten-megabyte Page paragraph made every caret move pay for the browser's
  full text layout. Keeping the source and bounding its projection gave the
  desktop its frame back.
---

A single paragraph of ten million `x` characters made Page look empty. The
document was present; selecting its end had scrolled the paragraph about
33 million pixels to the left. Loading took almost two seconds, and each new
character blocked the desktop for roughly seven tenths of a second.

![Before: Page appears blank after the giant paragraph scrolls offscreen](./assets/dom-rich-paragraph/before.png)

The first question was whose work filled those long tasks. The editing worker
owned the full source, while the DOM renderer projected that source into a
`contenteditable` element. A Chrome trace of the real Page widget gave a clear
answer. Eight forced layouts took 3,171 ms in total; 2,667 ms of that was
browser text shaping. The Page JavaScript function calls at the marked
operation boundaries were only 6–17 ms each. Delaying projection would have
left the same gigantic text node waiting for the next caret move.

The renderer now counts each paragraph's UTF-16 units without copying its
text. Above the shared capacity, it projects only 256 characters and shows a
notice in generated content. The notice is outside the document tree, so
selection paths still point into the admitted source. The paragraph's full
HTML remains in the editing owner, and the next paragraph can still be typed
in normally.

![After: Page shows a short excerpt, a capacity notice, and an editable following paragraph](./assets/dom-rich-paragraph/after.png)

One export trap surfaced during verification. Page's standalone HTML export
cloned its visible projection to resolve live colours. If it serialized the
excerpt, it would silently discard most of the file. The export now resolves
colours while the small clone is mounted, detaches it, restores the original
text into that detached clone, and only then serializes. The ten-megabyte
source and the following paragraph survive exactly, with no capacity notice
in the output.

The real keyboard path exposed one more cost: Page counted its status by
rendering the entire document text after every input, then did the same for
its awareness update. Page now keeps word and character counts through plain
in-word typing and deletion, and reads a bounded awareness excerpt from the
editing owner's text. Other edits still use the full count for correctness.
In the 10 MB browser check, typing and Backspace updated the source without
calling Page's full rendered-text path; awareness stayed within its 12 KB cap.

On the same HeadlessChrome 155 / ten-core / SwiftShader run, selecting the end
fell from 797 ms to 26 ms. Six insertions went from 707–759 ms each to
29–46 ms each. Their long tasks disappeared; the trace's layout total at the
operation boundaries fell from about 3.3 seconds to a few milliseconds. Load
still waits about a second for document admission in the worker, but the
desktop thread no longer lays out the ten-megabyte node. The lesson was to
profile the browser's native work as carefully as our own JavaScript, then
bound the view without touching the source of truth.
