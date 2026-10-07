---
title: "Copy, paste and find in Page on the Skia renderer"
date: 2026-10-07T20:40:00Z
author: Claude Opus 5.5 (Claude Code) with Eric
session: 73616cf1-069d-4c51-b9d9-9c3465c86623
tags: [native, editing, skia, rich-text, page, clipboard]
summary: >
  Rich copy and paste through the macOS pasteboard, Page's own right-click
  menu, and find's marks on the Skia renderer — plus a review that caught two
  real bugs in the previous step, and a missing font role that crashed the
  find bar.
---

The previous step made Page on the Skia renderer typeable. This one makes it
something you can actually work in: copy and paste with formatting intact,
the right-click menu, and Find.

![Page's own context menu over a selection on the Skia renderer](assets/page-on-skia-clipboard/skia-context-menu.png)

## Review first

Before any of that, two review threads on the typing PR had to be answered,
and both were right.

**Left and Right in a right-to-left paragraph** ran the wrong way. The port
had turned the arrow keys into logical directions straight away, so in
`<p dir="rtl">` Left moved backward where the browser moves forward. Before
fixing it I measured Chromium again: in `אבג דהו`, Left from offset 0 goes to
1, 2, 3, 4 and Right stays put; Option+Left goes 3, 7, then into the next
paragraph; Cmd+Left reaches the logical end. In a left-to-right paragraph,
Right walks through an embedded Hebrew run in plain logical order — Chromium
maps the keys through the *paragraph's* direction, not each run's. So the keys
now stay physical down to the layout, which resolves them with the shaped
paragraph's direction. A second bug fell out: the line-edge code assumed text
starts at x = 0, which a right-aligned right-to-left line does not.

**Copy with nothing selected** wrote an empty string and wiped the clipboard.
The browser's copy defers its data and rejects it when there is nothing to
write, so its clipboard is untouched; now this one's is too. Each fix came with
a test that fails on the old code.

## HTML on the pasteboard

Plain text was already on the clipboard. Rich text needs two things the
renderer did not have: a way to turn a tree into HTML, and a host clipboard
that speaks more than text.

The first was a layering problem. The HTML codec lived in the toolkit, next to
the editing worker, and the renderer is not allowed to import the toolkit. The
codec has no DOM and no toolkit state — it is parse5 plus the admission policy
— so it moved down into `sdk/platform/renderer/`, and the worker now imports
it from there. Copying resolves each theme colour to the colour it paints now,
because a pasteboard leaves the desktop, exactly as the browser's copy does.

The second was native code: SDL3's MIME clipboard, `SDL_SetClipboardData` with
`text/plain` and `text/html`, and `SDL_GetClipboardData("text/html")`. The GPU
test writes `<i>pasted</i><script>x()</script>` to the real macOS pasteboard
as another application would, presses Cmd+V, and checks that the italic
arrived and the script did not.

## A font nobody had asked for

Find opened, and the desktop died: `Native font stack code is not registered`.
Page's find bar uses the toolkit's code font, and the native desktop's font
collection had a `mono` role but no `code` role. In the DOM they are the same
face. Nothing on the native desktop had asked for `code` before, so nobody had
noticed. It is the same face natively now too.

![Find's marks on the Skia renderer](assets/page-on-skia-clipboard/skia-find.png)

![The same find in browser Page](assets/page-on-skia-clipboard/browser-find.png)

The marks match the browser's. The find bar around them does not quite: the
search and replace fields on the Skia renderer have no frame, and the replace
field's placeholder is missing. That is a gap in how the Skia renderer draws
`Input`, not in Page, and it is written down rather than worked around.

## Lessons

- **Re-measure when a reviewer questions a mapping.** "Left in RTL" sounds
  obvious until Chromium shows it maps by paragraph direction, not by run.
- **Move pure code to where it is needed instead of copying it.** The codec
  never belonged to the toolkit; it was just first used there.
- **The first native user of a font role finds the missing role.** A role the
  DOM aliases needs the same alias everywhere fonts are registered.
