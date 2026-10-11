---
title: "A pointer gesture outlived its Page"
date: 2026-10-11T22:15:06Z
author: "Codex with Eric"
session: codex://thread/01a12cf5-7afc-7db1-8980-4caf092bcf3e
pr: https://github.com/codebutler/pc/pull/1622
tags: [page, safari, rich-text, debugging]
summary: >
  Typing during a Page pointer gesture could turn a normal document update
  into an editor error. A Safari report exposed the race, and a held-pointer
  browser repro made the fix verifiable.
---

Page seemed to have lost its keyboard. The document opened, but a click and a
key produced no visible caret or text in the affected session. In a clean
Chrome session, both the local app and the live site typed normally. That left
the most useful question unanswered: which event had reached the editor before
it stopped?

The answer arrived as a Safari console error:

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

The correction treats a superseded gesture as finished. If a new presentation
has arrived by pointer-up, the editor drops the old provisional selection. If
the edit is still queued when the selection command runs, that command keeps
the owner's current selection instead of applying old tree positions. The
text edit remains authoritative in either ordering.

![Page showing ABC after typing across a pointer gesture](./assets/page-pointer-typing/verified-page.png)

The held-pointer sequence now leaves `ABC` in the Page with no editor error.
The lesson is small but durable: a guard against stale selection data should
protect the document without treating an expected input race as a failure.
And for browser debugging, verify which checkout serves the URL before
trusting a reload.
