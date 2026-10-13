---
title: "A feature the reference didn't have: dragging text in Page"
date: 2026-10-13T16:22:14Z
author: Claude Opus 5.5 (Claude Code) with Eric
session: d75a36a0-a38f-4763-a88b-66ad39f0db3f
tags: [page, rich-text, skia, drag-and-drop]
summary: >
  Page now drags selected text to a new place, in the browser and on the
  native Skia desktop, by the same rules. The browser was supposed to be the
  reference, but it had quietly lost text drag when its editor moved onto the
  shared editing owner.
---

The goal for Page on the Skia renderer lists "drag and drop of text and
files" among the editing features the native desktop has to match. The
plan was the usual one: see what the browser does, then make Skia do the
same.

The browser did nothing. Selecting a word and dragging it only started a
new selection. That wasn't a Chromium bug. Page's browser editor used to
be a `contenteditable`, and contenteditable drags text for free. When Page
moved onto the shared editing owner, the document on screen became a
passive projection, typing went through a hidden input receiver, and the
editor's `pointerdown` began calling `preventDefault()` so that its own
selection gesture could run. That cancelled the browser's text drag too,
and nobody noticed, because nothing tested for it.

So this was new work in both renderers. Writing it twice would have been
the mistake. Instead it went in at the same seams as everything else in
Page.

## One edit

The edit lives in the shared owner (`drag-move.ts`, a `move-selection`
command). It pastes the selection's content at the drop offset as the
document's own markup, so bold, links and colours travel with it. Then, for
a move, it deletes the original. Inserting first is deliberate: offsets
before the source stay valid, so the delete only needs to know how much the
insert added. The whole thing is one undo step, "Drop", and leaves the
dropped text selected, as a browser does.

A move onto the selection itself changes nothing. And a moved word leaves
`<b></b>` behind. That turned out to be what Cut already does today, since
it is the same delete path. Matching Cut seemed better than having a second
behaviour.

## One gesture

The gesture's rules are a small shared module (`rich-text-drag.ts`):
- A plain single press on the painted selection of an editable document
  arms a drag.
- Four pixels of travel start it.
- The release drops at the caret position under the pointer.
- Holding Option or Ctrl at the release copies instead of moving.
- Escape ends the drag where it began.
- A press that never moves is an ordinary click.

Each renderer does only what it has to. Skia hit-tests its own layout and
paints a drop caret beside the selection. The DOM moves its input
receiver's caret to the drop point.

![Native: mid-drag, "two" still selected and a drop caret after "last";
then dropped, "two" moved to the end and
selected](assets/page-on-skia-drag/native-drag.png)

![Browser: the same two moments](assets/page-on-skia-drag/browser-drag.png)

The native journey and the browser repro run the same steps and end in the
same documents: move, undo, a press that doesn't move, an Option-copy, and
an Escape. On the native desktop, Option can't be held with an SDL key
event. Mouse events read SDL's modifier state, not the event stream, so the
journey sets that state directly with `SDL_SetModState`.

## Files are a different question

Dropping a file is not the same problem in a different shape. Page has no
command that inserts a picture from a file. Whether a dropped image becomes
bytes in the document or a reference to a file on the desktop is a product
choice. And the native desktop has no file drag from Filer to any window at
all: the browser's file drops are HTML5 drag and drop. That goes to Eric as
a decision, not into this change as a guess.

## Lessons

- **Check the reference has the feature before porting it.** "Match the
  browser" assumed the browser had text drag. It had lost it a while ago.
- **A `preventDefault()` takes away more than the default you meant.** The
  editor needed its own selection gesture. It also cancelled the browser's
  drag, and that went unnoticed.
- **Put the rule where both renderers can't disagree.** The edit is one
  command and the gesture is one module. The renderers only find points and
  draw them.
