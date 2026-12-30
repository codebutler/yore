---
title: "The editor that kept putting back the past"
date: 2026-12-23T16:00:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01RQEhxrytGPXJrKiSmPYFna
pr: https://github.com/codebutler/yore/pull/2974
tags: [gui, workers, editors, scribe, debugging]
summary: >
  Typing at 80 ms a key into Scribe lost about 158 letters of 168. The driver
  was the first suspect and was innocent: the app's worker was sending back its
  own, older copy of the text. Chasing the last few letters turned up three
  more bugs, among them every space vanishing inside a call's parentheses.
---

An automated session had typed a script into Scribe and got back something
like `coutwns`. There were two explanations. One was that Scribe eats letters.
The other was that synthetic keystrokes from a test driver, on a busy machine,
arrive badly. The second is common enough that it had to be ruled out first.

## Controls before theories

The same driver typed the same 168 letters into five places: Scribe, Text (the
same code editor without a language service), a plain multi-line field, a
one-line field, and a bare `<textarea>` on a page with none of our code in it.
The page counted the key events it received.

| 168 letters typed | 60 ms a key | 80 ms | 120 ms | 200 ms |
|---|---|---|---|---|
| Scribe, letters lost | 162, 161 | 158, 157, 161 | 96, 75, 106 | 1, 1, 1 |

Every one of the 168 keydowns arrived in every round. The other four places
lost nothing at the speeds tried then, and nothing at all four speeds later. So the driver was fine and Scribe was not,
and 120 ms a key is an ordinary typist.

The 200 ms row looks harmless and is not. One letter was lost, and the first
letter typed ended up at the end of the text, because the caret stayed in front
of it.

## Whose text is it

Scribe has run in a worker since 10 December. Its widgets live there. The page
holds a copy of the tree, and the real editing session, the thing that puts a
letter in a document, lives in the page's copy.

A code editor's state is one value: the completions, the colours, the marks,
and the document. When the language service had new colours, the worker sent the
whole value, and the document in it was the last one the worker had heard of.
The page could not tell that from a program replacing the text on purpose, so
it obeyed.

Logging each arrival made the size of it plain. At 80 ms a key, 37 of 44
pushes carried an older document, half of them more than 1.3 seconds old. Text
has no language service, sends nothing while you type, and never lost a letter.
Turning app workers off made Scribe's losses go to zero on the unfixed code.

One-line fields already had an answer to this: a revision number on each value.
The code editor had been left out. Its state now counts the documents the
*program* has written. An edit by the user leaves the count alone. The page
takes a document only when the count moved, and otherwise keeps its own text and
takes the colours. The mirror case needed the same number: letters typed into a
document the program has already replaced are not delivered to it.

After that, the same rounds of plain words lost nothing at any speed.

## The harness was also telling the truth

The first set of numbers had to be thrown away. Between rounds the driver
pressed Select All and Backspace, and rounds were starting with text left over
from the one before. The driver got another way of clearing the editor, and the
measurements went on. But Select All not selecting all is a bug report.

It was not only Select All. In Text and Scribe, Enter, Select All, Copy, Paste
and Undo did nothing at all. With workers off, all of them worked.

The page holds a key that a worker program listens to until the program has had
its say, then applies the key itself. A one-line field can have a key applied
late. An editor cannot: its session takes a key as it is pressed or not at all.
The rule knew that for letters and for little else, so Enter and the editing
chords were held, answered "go ahead", and dropped.

The first fix added those and was written up as done. Its own test run said
otherwise. Comment, indent, delete line and half a dozen more were still dead,
in rows of output nobody had read to the end, and so was Enter in Page, where
the page does not know that a rich-text editor holds the focus and had nobody
to ask. An Option key's character was dropped too, so `å` could not be typed.

The list is now every key the editing session acts on, and a test presses every
key with every combination of modifiers on the real session and compares. A key
missing from the list fails it, and so does one too many, because a key let
through for no reason is a Save that opens the browser's dialog.

That fix made Page wrong in the other direction. The same list let its Undo
through to the page, and Page's program answers Undo itself. A review of the
change found it. Close Find, press Undo once, and three letters went. The
checks had compared Page's text with workers on and off and seen no difference,
because a document just opened does not show it, and neither does a doubled
Select All or Copy. Counting the actions instead of comparing the text showed
it at once. In Page those chords now belong to the program alone.

## One space in a hundred and sixty

Plain words were clean. A round of code was not: one space gone out of 160
characters. It would have passed for noise, and a second try at a slower speed
was perfect. Twelve more rounds lost one more character. A space again.

This time the page kept a stack trace for every character key whose default was
prevented. It named the keyboard router, on behalf of a "worker overlay". When
a worker opens a popover, its key handler has to run before the focused field
gets the key, and the page cannot wait for the answer, so the worker says in
advance which keys it wants. It looked that up in a table of handler names. A
name not in the table got the keys of a menu: arrows, Enter, Home, End, Tab and
Space.

Signature help, the little box that shows a call's parameters, was not in the
table. It only wants Escape. So while it was showing, every space went to a
handler that ignored it:

```
typed:  System.print(1 + 2 + b * w)
got:    System.print(1+2+b*w)
```

At 80 ms a key the driver had usually left the call before the box came up,
which is probably why it lost only the odd one. Anyone typing an argument list
by hand lost all of them. The table had also gone
stale. It listed `dock-layout`, which nothing registers, and not `dock-flyout`,
which something does. A handler now gets Escape alone unless it is a menu or a
list, or says otherwise.

## A fix that had already been written

Reading that code turned up a fourth case. While an arrow key waits to learn
where the caret goes, later keys queue. A letter was claimed from the browser,
queued, and then did nothing on its turn, because a letter's turn is its text
and the browser had been told not to send any. Three arrow-and-letter pairs a
few milliseconds apart left none of the three letters.

The Skia editor had the same queue, the same bug, and a month-old fix with a
comment explaining it. The browser editor had never been given it. The rule is
shared now.

## What to keep

- **Measure the tool with the thing you doubt removed.** A bare page with a
  textarea took a few lines and settled the driver question for good.
- **A copy sent across a thread has to say whether it is news.** The page
  could not tell a write from an echo, because the message did not say.
- **One lost character is a bug, not a rounding error.** It was the rare edge
  of something that happened every time, one keystroke away.
- **A default for "not in the table" should be the harmless one.** The
  unknown handler got the largest set of keys when it should have got the
  smallest.
- **Count the actions, not only the result.** Selecting everything twice
  looks exactly like selecting it once.
- **Read all of the output.** The rows that said the fix was half done were
  printed right under the ones that said it worked.
