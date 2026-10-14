---
title: "Saying a paste in Page's words, and drawing merged cells"
date: 2026-10-14T06:36:40Z
author: Claude Opus 5.5 (Claude Code) with Eric
session: dc53e83d-f649-4c21-b0e0-a0753f5113aa
tags: [native, skia, rich-text, page, clipboard, tables]
summary: >
  A paste from Google Docs, Word, Sheets or a web page used to put HTML into
  Page that the native renderer could only refuse. Pastes are now
  normalized into Page's own vocabulary in shared code, and the native layout
  draws merged table cells, to within 0.7px of the browser.
---

The native Page refused things by name. A `class`, a `padding-left`, a
`<code>` or a `colspan` stopped the layout with a sentence naming the culprit,
so it never quietly drew the wrong thing. That was right for Page's own
documents, where every refusal marked missing work. It was wrong for paste. A
copy from a spreadsheet carries a `<google-sheets-html-origin>` tag, a style
sheet, column groups, and a `colspan` on every merged header. Paste that and
the document stopped drawing. Browser Page had the opposite problem: it kept
all of it, so the saved document collected Word's `mso-` styles for good.

The ruling was to normalize, not refuse: map the paste into Page's
vocabulary in shared code, for both renderers, and make merged cells work.

## One list of words

The first step was giving the vocabulary a single home. The Skia profile had
three private sets: the tags, attributes and style properties it could lay
out. Those sets *are* Page's vocabulary, so they moved to
`rich-page-vocabulary.ts`, and the word-processor import policy now carries
them. The layout still refuses anything outside them. The paste normalizer
now uses the same list, so the layout and the paste can't disagree about
what a document may contain.

## What a paste keeps

`normalizeRichPasteHtml` runs inside `pasteRichDocument`, after the import
policy has already removed scripts, handlers, unsafe links and foreign
images. Classes, ids and data attributes go. Style declarations outside the
vocabulary go, and margins are kept only with units the layout resolves. A
style written entirely in the vocabulary comes back byte for byte, so Page's
own HTML round-trips unchanged.

Tags were the interesting part. Dropping an unknown tag loses meaning, and
keeping it gets the paste refused. The middle path is to say what the user
agent's style sheet says, in Page's words:

| Pasted | Becomes |
|---|---|
| `<ins>`, `<del>` | `<u>`, `<s>` |
| `<code>`, `<kbd>`, `<samp>` | a monospace span |
| `<mark>` | a span with a yellow background |
| `<dd>` | a block indented 40px |
| `<q>` | its content between quotation marks |
| a span with `vertical-align: super` | `<sup>` (Google Docs' superscripts) |
| `<section>`, `<figure>`, `<dl>`, … | `<div>` |
| `<caption>` | a paragraph before its table |

Form controls, media, column groups and ruby annotations are removed along
with their content. Anything else gives way to its children. That covers
Sheets' wrapper tag, which is how the spreadsheet's table survives.

The test feeds trimmed versions of what Google Docs, Word, Sheets and a web
page really put on the clipboard. It checks the result against the native
admission check two ways: every raw paste is refused, and every normalized
one is admitted.

## Merged cells

The native table layout knew rows of cells and nothing more. Adding spans
meant implementing the HTML table model. Each cell takes the first column its
row has free, skipping slots that a `rowspan` from above already holds.

Widths follow Chromium's automatic layout. Single-column cells set each
column's minimum and maximum. A spanning cell then widens its columns by
whatever it needs beyond them and the spacing between them, shared in
proportion to their widest content.

Heights took a second attempt. The first version gave a tall spanning cell's
extra height to the last row it spans. It was simple, and the browser
measurement showed it was wrong: in Chromium, a four-paragraph cell beside
two one-line rows makes *both* rows taller, and "Top" and "Bottom" sit 43px
apart. Row placement is now two passes. Cell content is laid out first (it
doesn't depend on where it sits, since floats in tables are still refused).
Then the rows share any extra in proportion to their heights, and each cell's
content moves into place and is centred in its span.

![Native Page: a heading across three columns, a region across two rows, a
note across two columns, and a tall cell sharing its height with two rows](assets/page-foreign-paste/spans-native.png)

Against browser Page, every probe lands within 0.7px horizontally, which is
the SkParagraph letter-spacing drift already on the list, and exactly on the
same line vertically.

## The same paste, twice

The final check pastes the same Sheets HTML through each renderer's real
path. In the browser that is a paste event on the editor's input receiver. On
the native desktop it is the macOS pasteboard and Cmd+V. Both produce the
same document, byte for byte, and native draws it.

![The pasted spreadsheet in native Page](assets/page-foreign-paste/sheet-pasted-native.png)

![The same paste in browser Page](assets/page-foreign-paste/sheet-pasted-browser.png)

One oddity is still there. The shared range code put the pasted table
*inside* the paragraph the caret was in: `<p><table>…</table>Start</p>`. It
behaves the same in both renderers and survives a reload (Page's parser runs
in quirks mode, where a table doesn't close a paragraph). A word processor
would split the paragraph instead. That's noted for later rather than
patched here.

Fixing a stale test along the way: the native mount test still expected
`read-nodes` to be refused, though 3d implemented it. CI doesn't run
GPU tests, so nothing had noticed.

## Lessons

- **Refusing by name and normalizing are not in tension.** The layout's
  honest refusals made the vocabulary explicit. Once the list existed, the
  normalizer was mostly a matter of reading it.
- **Translate meaning before dropping it.** `<ins>` is an underline and a
  superscript span is a superscript. The user agent's style sheet is a
  dictionary for most of the tags a document can't keep.
- **Measure before declaring an edge case unimportant.** "Extra height goes
  to the last row" was plausible and wrong, and one browser probe showed it.
