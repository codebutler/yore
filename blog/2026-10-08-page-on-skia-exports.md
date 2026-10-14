---
title: "Fourteen words: Page's exports on the Skia renderer, and two browser bugs they found"
date: 2026-10-08T03:05:00Z
author: Claude Opus 5.5 (Claude Code) with Eric
session: d75a36a0-a38f-4763-a88b-66ad39f0db3f
tags: [native, skia, rich-text, page, export, pdf]
summary: >
  Native Page now exports Markdown, HTML and PDF, counts words, and runs its
  whole document window (versions, rename, drafts, close prompts). Matching
  the browser byte for byte turned up two browser bugs: a word count that
  ignored every paragraph break, and a PDF export that never drew the page
  it was given.
---

The last native refusals in Page were its exports. Asking the Skia renderer
for the document's node tree, its Markdown, its styled blocks or a PDF
threw "does not implement" by name. Box 3 of the goal says every Page
command and export works natively, so this step was about making those
calls work. The interesting part was what "works" means when the reference
implementation is itself wrong.

## The tree, not the DOM

Every browser export read the live DOM: `getNodes` walked the editor's
elements, `getDocument` parsed `getHtml()` with a `DOMParser`, and the
standalone HTML export cloned the editor and asked `getComputedStyle`. None
of that exists without a browser. All of it can be read from the admitted
tree the shared editing owner already holds.

So the node tree became `rich-html-nodes.ts`: the same plain data
`getNodes` returns, built from the tree, with each node's HTML coming from
the shared codec. The styled-block reader moved out of the DOM backend to
read those nodes instead of elements, and the DOM renderer now uses it as
well. That move exposed the first surprise. Main's DOM reader returned
blocks with no colours at all. It never read `data-yore-text-color` (how
Page stores colour), and its `parseColor` didn't know `yellow`. A
highlighted, coloured paragraph went through `getDocument` and came back
plain. The shared reader keeps both, in both renderers.

The test fixture holds marks, a link, theme and concrete colours, a
highlight, a list, a quote, code, a table and a Clipart. Native Markdown,
styled blocks and standalone HTML all equal browser Page's byte for byte
(`docs/repros/page-exports.browser.json`). The one difference the tests
caught along the way was the accent colour. The native window followed the
Mac's dark appearance while the browser reference had been taken in light.

## Fourteen words

The status bar says how many words a document has. Opening the blocks
fixture in browser Page showed **14 words**. The document has 29.

The first guess was a projection that hadn't finished building. But 14 was
not a random prefix: it was every word up to the blockquote, *if the block
breaks were removed*. "BlocksCentered", "lineRight",
"lineOneTwoNestedNested"… run together, that is fourteen tokens.

That is `textContent`, not `innerText`. Page counts right after opening,
while its window is still hidden. An element that isn't rendered has no
layout, so `innerText` quietly falls back to `textContent` and every
paragraph break disappears. That fits the "20/140 vs 23/146" count
mismatch on the known-bugs list: a count that comes out a little low, by
the words that glued together.

The native port already computed rendered text with the HTML standard's
`innerText` algorithm over the tree (`rich-rendered-text.ts`). The fix was
to give the browser the same answer: a shared document's text now comes
from its presented tree in both renderers, so the count no longer depends
on whether a window has painted. The algorithm needed one more rule to
equal Chromium everywhere: embedded art. An `img` contributes nothing (the
spaces around it stay, since it's an inline box). Each SVG `text` element
reads as a block of its text, `"Text \nHi\n after"`. The shared reader now
matches Chromium's `innerText` on every fixture and on all thirty
FancyText styles.

## A PDF that never saw the page

Native PDF export draws the laid-out document at twice its size and cuts it
into letter pages with the same geometry as the browser export (36pt
margins, page-wide slices). Each page is a JPEG from a new native encoder,
`ys_image_jpeg`, and a seventy-line writer assembles the PDF.

To check the geometry I opened the browser's PDF of the same document. It
was wrong in almost every way: a sans-serif face where Page uses Times, no
padding, doubled line spacing, no cat, and a page-tall gap before the last
word. The browser export rasterizes the editor with html2canvas, and
html2canvas can't see the styles adopted into the window's shadow root.

![Top: browser Page's PDF of the export fixture — sans text, no padding,
the Clipart missing, a huge gap before "end". Bottom: the native PDF of the
same document — Times, the list, quote, code block, table and the cat, as
the editor shows it](assets/page-on-skia-exports/pdf-browser-vs-native.png)

Copying that output would have been parity with a bug. The native export
draws what the editor shows, and the browser's PDF goes on the known-bugs
list as a separate fix.

## The rest of the document window

The document window (titlebar menu, versions and Revert, rename-follow,
drafts, the close prompt) belongs to the shared document system, not the
renderer. A new native journey drives it with SDL events anyway, to prove
it really is shared. It autosaves typed text, names a version, edits, and
reverts. It opens the titlebar menu, renames the file underneath the
window and watches the title follow. It closes an edited draft and clicks
Cancel, then Delete, and checks that the draft's editor is torn down.

![The native titlebar document menu: New, Open, Recents, Undo ⌘Z, Redo
⇧⌘Z, History, Move, Export, Duplicate, Revert to, Name This Version, Print
⌘P, YoreLink](assets/page-on-skia-exports/document-menu-native.png)

It found one real gap: the native menus said `Ctrl+Z` on a Mac. The
browser shell sets the shortcut platform at boot, and the native desktop
never did.

## Three Selects with nothing in them

The last post left the native toolbar's Selects with no frame and no room
for their chevron. Their look lived only in the DOM recipe's CSS, so they
got shared defaults that both renderers read: the frame, padding and type
the browser actually paints. While matching them, the Find bar turned out
to have the same problem. Its fields had no border, and they drew their
padding twice because the editor inside added its own 6px inset on top of
the field's. Now the fields take their padding from layout, centre a single
line, and draw their placeholder.

Main got there at the same time. #1666 landed typed `input` and `select`
recipes of its own while this branch was in review, and the merge had 29
conflicting hunks over the same few lines: both sides had replaced the
editor's hard-coded 6px with a field inset, under different names. Main's
recipes won, with this branch's placeholder and bare-field frame added on
top, and one measurement settled which numbers were right. Before #1666 the
base sheet's `input[type=text]` rule outranked the recipe; after it, the
recipe sheet does, and a Chromium field computes 16px type in a 26px box.
The look "the browser actually paints" had moved under the branch.

The Select's chevron also sat in the wrong place. It is positioned with
percentages, and the native layout ignored percentage offsets. Yoga has
them (`setPositionPercent`), resolved against the padding box as in CSS;
they were simply never passed through.

With the frames drawn, a new difference showed. The browser's Selects read
"Paragraph", "Times New Roman" and "12". The native ones were 25px wide and
empty. The label is a `grow()` Text, which is `flex: 1 1 0` in CSS. A
browser sizes a fit-content flex container from its items' content, so a
zero basis doesn't matter. Yoga sizes it from the bases, so the label got
no room at all. In a row that hugs its content, the native layout now uses
the item's content as its basis. A unit test reproduces it: before the fix
it measured a 25px Select around a 0px label; after, 88 around 63.

## A toast for every keystroke

Comparing the Find bar against the browser turned up a toast in the
browser's corner: "Could not apply the editor operation." It came up when
"fox" was typed into Find, on main too, and only in a document that had a
bold word in it.

The console said `Rich editing command has a stale base revision`. A message
naming the command and both revisions made it specific: `select at 1, now
2`. Find selects the first match on every keystroke. The editor sent each
selection with the revision of the snapshot it had on screen, but a
selection is itself a revision. When "f" and "fo" both selected a match
before the first selection was presented, the second carried revision 1
into a document already at 2, and the editing worker refused it as it
should. The bold word only changed the timing.

Both renderers built the selection that way, so both got the same fix. A
text selection now joins the editing queue behind whatever came before and
applies at the revision that is current when its turn comes. It is refused
only if the text its offsets were measured in has changed, which is the one
case where the offsets really are stale.

## What's left

Print. The native desktop has no print host, so Page's Print… throws.
Whether native Print should open the macOS print dialog, write a PDF, or
go to something that feels like Yore's own printer is a design question,
and it's Eric's.

## Lessons

- **When a number is wrong, look at its shape before its size.** Fourteen
  words was exactly the paragraph-glued `textContent` count. The bug was
  readable in the number before any code was opened.
- **Read the reference before matching it.** "Byte for byte with the
  browser" is the right bar for Markdown. It's the wrong bar for a PDF the
  browser draws incorrectly.
- **Move a reader to the shared tier and both renderers get its fixes.**
  The colour-dropping `getDocument` and the hidden-window count were both
  browser bugs. Both were fixed because the native port needed the same
  code without a DOM.
