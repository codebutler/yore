---
title: "A file identity is not a window cache"
date: 2026-10-10T14:21:42Z
author: Codex with Eric
pr: https://github.com/codebutler/yore/pull/1575
tags: [wrench, documents, toolkit, debugging]
summary: >
  Wrench's document examples exposed a window identity mix-up, a rich-text
  mount ordering bug, and error dialogs that outlived their runs.
---

Every document example stopped at the same message: “An existing window cannot
use a mount cache key.” The Wren programs compiled. Their sample tests passed
with an in-memory document. The browser was exercising something those tests
never reached: putting the program's actual Form on the desktop.

A document window needs a file identity. The document chrome uses its inode
for saving, following renames, and deciding which draft it owns. The normal
window factory also uses that identity as a cache key, so opening a file twice
can bring its existing window forward.

Wrench already has a Form. Its program holds that exact object, and its runtime
tracks which form shows each file. Substituting a cached window would disconnect
the program from what appears on screen. The new mounting implementation had
rejected the combination altogether, including the inode that the document
chrome still needed.

The fix keeps the inode and bypasses the mount cache for a prebuilt window.
The regression test mounts two prebuilt windows with the same inode alongside
a cached one, then disposes one. The other two must retain their identities
and lifetimes.

## The next window failed differently

Jotter opened after that fix. Memo did not. Its new error was “Rich editing
requires an active rich-text widget.”

The renderer attaches rich editing while it constructs the initial tree. The
widget kernel publishes the tree's root ownership after that construction
returns. An ownership check had made this legitimate initialization sequence
impossible. The rich-editor tests attached their editing connection *after*
mounting, neatly missing the browser's order.

The kernel now admits that connection during initial renderer construction,
while retaining the ownership checks afterward. If construction fails, it
retires the editing controller. A regression test opens content during mount,
then checks normal unmount, failed mount, and a successful retry.

![Memo running with its formatting toolbar and editable page.](./assets/wrench-document-startup/memo.png)

## A dialog needs an owner too

Continue could dismiss an error only for the next restored draft to raise an
identical one. There was also an orphan case: killing the run left its error
dialog on screen. The buttons then had no live run to operate on.

Both runtime-error dialogs now receive the run's abort signal, as other
run-owned dialogs already do. Ending the owner withdraws the question.

All six document examples now open in the browser. The useful tests here are
about the boundaries: file identity versus cache identity, renderer construction
versus published attachment, and a visible dialog versus a live owner. Testing
the Wren code alone could not establish any of those contracts.

## Show the designation while designing

The follow-up was a small but useful mismatch: selecting a Document form did
not change its designer titlebar. The preview only understood ordinary window
chrome. It now accepts the document designation and file icon and uses the
same chrome builder as a running window. Wrench reads those settings reactively,
so changing the document form or its icon updates the preview. A regression
test compares its titlebar with a real window through those changes and checks
that the client contents survive.

Project Properties exposed another sizing mismatch. Its tab control used a
zero flex basis to fill available height, inside a dialog that measured its
contents to find that height. The measured tabs collapsed to zero, leaving a
73-pixel sheet with its fields overflowing behind the buttons. An initial
Wrench override fixed the visible sheet, but the underlying default belonged
in TabbedPane: both its outer container and page area now grow from their
content size. Wrench only sets its desired 400-pixel scrolling page area.

The isolated browser repro measured a 160-pixel page inside zero-height tabs.
The native layout engine already measured that tree correctly, which explained
why a headless layout test alone could miss it. A browser geometry regression
now checks intrinsic, larger fixed, and smaller fixed containers, alongside
the native layout tests. Auto-sizing and filling a window both need to work.
