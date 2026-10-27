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
text. Above DOM's measured limits, it projects only 256 characters and shows a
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

Copy and cut had the same trap: their clipboard clone was capped while cut
still deleted the full selection. The clipboard now resolves colours with the
small mounted clone, detaches it, restores the full source, and derives plain
text from the admitted tree. A real Page cut of the ten-megabyte selection put
all 10,485,766 selected characters on the clipboard before deleting them.
Printing still uses the visible excerpt; expanding it for print would put the
same huge text node back into browser layout.

The real keyboard path exposed one more cost: Page counted its status by
rendering the entire document text after every input, then did the same for
its awareness update. Page now keeps word and character counts through plain
in-word typing and deletion, and reads a bounded awareness excerpt from the
editing owner's text. Other edits still use the full count for correctness.
In the 10 MB browser check, typing and Backspace updated the source without
calling Page's full rendered-text path; awareness stayed within its 12 KB cap.

The original Skia limit was too high for DOM. At 250K and 500K unbroken units,
end insertions took 18 and 33 ms; at 1M they produced 61 ms long tasks, and
at 2M they produced 123–134 ms tasks. A later frame-clock trace also caught
seconds of deferred Chromium raster work from an admitted wide line. DOM now
caps a paragraph at 131,072 units or an unbroken run at 4,096 units. Skia
supplies its own native and geometry limits; both renderers share the excerpt
and notice policy.

On HeadlessChrome 155 / ten cores / SwiftShader, the final ten-megabyte run
loaded in 953 ms, selected its logical end in 14 ms, and completed six end
insertions in 20–23 ms each, without operation or deferred long tasks. The
baseline took 1,895 ms to load, 797 ms to select, and 707–759 ms per
insertion. The visible caret at the logical end is clamped to the excerpt
edge; source positions beyond it remain in the editing owner. The lesson was
to profile browser layout and deferred raster work as carefully as our own
JavaScript, then bound the view without touching the source of truth.
