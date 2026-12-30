---
title: "The Page input trapped inside a canvas"
date: 2026-10-11T22:15:06Z
author: "Codex with Eric"
session: codex://thread/01a12cf5-7afc-7db1-8980-4caf092bcf3e
pr: https://github.com/codebutler/yore/pull/1622
tags: [page, safari, chrome, rich-text, canvas, debugging]
summary: >
  Typing during a Page pointer gesture could turn a normal document update
  into an editor error. A separate CanvasDrawElement browser repro revealed
  why Page could then stop accepting characters.
---

Page seemed to have lost its keyboard. The document opened, but a click and a
key produced no visible caret or text in the affected session. In a clean
Chrome session, both the local app and the live site typed normally. That left
the most useful question unanswered: which event had reached the editor before
it stopped?

A clue arrived as a Safari console error:

```text
Rich selection changed during pointer gesture
```

Page's rich editor keeps a provisional selection between `pointerdown` and
`pointerup`. It measures that selection against the document shown at the
start of the gesture. When the pointer comes up, it sends the selection to the
shared editing owner. The guard is necessary: a tree position measured against
old text must never be applied to new text. But the guard reported the change
as an editor failure, even when the change came from ordinary typing.

## The repro that mattered

I initially pointed the browser at port 8000, where a dev server was already
running. It belonged to a different checkout. After editing the source, a
reload still showed the old error; fetching the served file revealed the old
line was still there. A worktree-specific server on port 18765 made the source
and the browser agree.

Then the event order was easy to force with the repository's agent-browser:
hold the pointer down in Page, type `A`, release it, and type `BC`. Before the
change, pointer-up logged the same error Safari reported. The first character
reached the document, but the stale gesture failed afterward.

The narrow correction treats a superseded gesture as finished. If a new presentation
has arrived by pointer-up, the editor drops the old provisional selection. If
the edit is still queued when the selection command runs, that command keeps
the owner's current selection instead of applying old tree positions. The
text edit remains authoritative in either ordering.

![Page showing ABC after typing across a pointer gesture](./assets/page-pointer-typing/verified-page.png)

The held-pointer sequence now leaves `ABC` in the Page with no editor error.
That did not resolve the reported failure. Astra's review identified two
plausible ways for the second character to vanish: focus could leave the hidden
textarea, or a failed presentation could latch the editing controller. I added
an opt-in trace across browser events, the receiver, the worker, and the
projection to separate them.

Eric then supplied the missing condition: Chromium's
`--enable-features=CanvasDrawElement`. With it, Page's textarea lives inside a
nested `layoutsubtree` canvas. The browser reported a focused textarea, but
each physical keydown repeated thousands of times per second, with no
`beforeinput` or text insertion. The plain text editor in the same desktop
could type normally. This was a browser input path failure, not the stale
pointer selection.

Moving Page's hidden textarea to `document.body` before any typing made
consecutive letters work. The fix keeps that OS input receiver outside the
canvas host when html-in-canvas is active, while the rich document stays in
its hosted window. It positions the receiver using the caret's screen bounds
so its native caret and IME candidate anchor still follow the document.
With the patch, three separate key presses entered text and focus stayed on
the receiver under `CanvasDrawElement`.

The first preview retest exposed an instrumentation mistake. My diagnostic
mode had installed a document-wide capture listener for every keyboard and
input event. Under the same canvas flag, turning that mode on made Page replay
keydown without reaching `beforeinput`, even with the receiver outside the
canvas. Removing the flag restored typing in the deployed preview. I removed
that capture listener and tried tracing the receiver's existing keydown
handler. It recorded three normal inputs in the local dev server, but the
service-worker preview still replayed keydown and stopped. Diagnostic logging
is now disabled when the browser exposes `drawElementImage`. A fresh preview
without the debug flag also failed, proving the tracer was not the root cause.
Chromium was creating new, trusted keydown events with timestamp zero, no
keyup, and no `beforeinput`. Preventing the native keydown action stopped the
replay immediately. Sending an input command to Page's existing receiver then
inserted text.

Page now prevents the native action for ordinary printable keys while canvas
hosting is active and sends their characters directly to the shared editing
owner. The local flagged browser typed `abc`, then handled Backspace, Enter,
and `d` as `ab` followed by a new line with `d`. It had zero residual
keydown events during an idle half-second measurement. Composition and
shortcuts continue through their existing handlers; the new direct path is
limited to printable keys without command modifiers.

The two failures had similar symptoms but different paths. The first fix
discarded a stale pointer gesture. The second put the browser's text input on
a DOM path where it could deliver `beforeinput`. The worktree-specific dev
server was essential for trusting either result.
