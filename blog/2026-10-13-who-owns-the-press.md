---
title: "Who Owns the Press"
date: 2026-10-13T20:09:16Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_a271dda2-ba8b-47bb-9b47-7902d2928b29
pr: https://github.com/codebutler/yore/pull/1662
tags: [renderer-boundary, input, editing, skia, refactor]
summary: >
  Four small interaction policies — which controls stop a window drag, what a
  word is, what a double-click is, and what Cmd+C does — each lived in the
  renderers, twice. Moving them into shared code fixed two DOM bugs nobody had
  reported, and replaying one key-sequence table against both renderers found a
  Skia undo bug that had been hiding behind a test harness.
---

Yore draws its desktop two ways. The DOM renderer builds real elements and lets
the browser do a lot of the work; the Skia renderer paints everything into a
canvas and has to do all of it itself. The renderer-boundary audit (epic #1491)
keeps finding the same pattern: a little piece of interaction policy written
once for each renderer, each copy slightly different. This slice took four of
them (audit B7, B8, B10 and B11).

## The drag lists that disagreed

A window can be "drag-anywhere": press on its content and drag, and the window
moves. That must not happen when you press on a button, a slider or a text
field. The DOM renderer decided this with a selector,
`input,textarea,button,select,[contenteditable]`. Skia had its own list of
widget kinds. The two lists disagreed, and both named `select`, which the
toolkit's `Select` never was: it is a `box` wearing a select recipe.

The fix the audit asked for is small. The kernel now marks every
pointer-owning kind with `interactions.dragBlock` when the widget is built, the
same flag `Widget.noDrag()` sets on anything else, and `Select` marks itself.
Skia reads only the flag. The DOM renderer projects it as a `data-no-drag`
attribute, which its frame drag and its toolkit drag both read through one
rule: a mark between the press and the thing that would be dragged blocks the
drag; a mark on that thing itself does not, so a reorderable button still drags
itself.

Before trusting it I put a drag-anywhere window in front of both renderers, on
`main` and on the branch, and pressed-and-dragged on each control in turn:

| Control | DOM on `main` | DOM now | Skia (both) |
|---|---|---|---|
| plain box | moves | moves | moves |
| Button, Input, TextArea, Slider | stays | stays | stays |
| Select | **moves** | stays | stays |
| CodeEditor | **moves** | stays | stays |

The DOM had been moving the window when you tried to pick from a `Select` or
select code in an editor. Its selector looked like a complete list of form
controls, but neither of those widgets is the native element the selector
named. Nobody had reported it, because no shipped app is drag-anywhere today;
Wren forms can be.

## A word and a double-click

B8 was bookkeeping. The double-click word regex existed in the DOM and in the
Skia paragraph code; the 500 ms / 4 px "is this the same click sequence" test
existed four times on the Skia path. There is now one `wordAround` and one
`continuesClickSequence`. The callers kept their own counting, on purpose: an
editor cycles character, word, line, then round again, while a button press
counts up per widget and pointer. Only the thresholds are shared.

## Cmd+C belonged to the renderer

B11 was the interesting one. Skia's `keyDefault` caught Cmd/Ctrl+C/X/V before
the editing session ever saw them and ran copy, cut and paste itself. The DOM
code editor had its own copy of the same chord test, and so did the browser
host that runs Skia in a page. Three recognizers, all slightly different about
the Alt key.

Now `editorClipboardChord` is the only recognizer. The editing session handles
the chord like any other key and answers with a request: copy or cut this
text, or paste. The Skia editor carries the request out with the host
clipboard. The session decides what a read-only field may do; the renderer
only does I/O. The `legacyKeyDefault` setting became `editingExecutor`
(`"shared"` or `"native-peer"`), and Skia's `#legacyKeyDefault` went away. Its
one branch released an armed button on Space-up, and it could not run: a
focused button never reaches `keyDefault`, and a focus change clears the armed
button first.

## The table that found a bug

B10 asked whether DOM's native `<input>` and Skia's shared editing session
behave the same at all. The audit had marked this unverified. Rather than
rebuild native fields on top of the session, I wrote the answer down as a
contract: `TEXT_FIELD_DELEGATION`, seven key sequences with the value and caret
each must leave. The cases are word delete, word movement, undo after a paste,
an input-method commit, select-all, and a word selection replaced by typing.
The session passed all of them headless on both keyboard platforms on the
first run.

Then I replayed the table with real keys in Chromium, and the first browser run
was a lie. I had filled the clipboard with `pbcopy`, but headless Chrome keeps
its own clipboard. Every paste inserted nothing, and the paste-then-undo cases
"passed" by undoing something else. A debug run that logged the raw events
showed `input: insertFromPaste` firing with an empty textarea behind it. The
fix was to fill the browser's own clipboard by copying from a throwaway
textarea with the browser's copy command.

With a real clipboard the result was clear. DOM passed every case on `main` and
on the branch. Skia on `main` failed one: type "ab", paste "XYZ", press Cmd+Z,
and both the paste and the typing disappeared. In a browser, Skia's paste
arrives from the page's `paste` event as plain text marked
`source: "paste"`, with no undo label. The session treated it as more typing
and merged it into the step before. A paste is now its own step however it
arrives, and the contract test sends paste the way the browser host does, so
it fails on the old code.

One more race turned up and stays open. In the browser host a cut has to write
to the clipboard during the browser's own `cut` event. If the chord is queued
behind a key that is still waiting on async layout, it runs after that event.
The cut copies but leaves the text. A real user rarely types that fast; the
test harness did every time. The audit records it for the input-routing work.

## Lessons

- **"A complete list" is a claim about the widgets, not the elements.** The
  DOM selector listed every native form control, and two toolkit controls
  slipped through because they are not native elements. A list keyed on what
  the toolkit means (its kinds) cannot miss that way.
- **Write a disagreement down as a table both sides must pass.** Arguing about
  whether native fields "behave the same" got nowhere. Seven rows with
  expected values found a real bug in an afternoon.
- **A verdict from a step that did nothing is the vacuous-truth trap.** The
  first browser run passed because paste was a no-op. Record what each step
  did (the value after the paste, not only after the undo) before trusting a
  green row.
