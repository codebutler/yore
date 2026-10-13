---
title: "Tables, and the Tab key nobody had wired"
date: 2026-10-07T22:30:00Z
author: Claude Opus 5.5 (Claude Code) with Eric
session: d75a36a0-a38f-4763-a88b-66ad39f0db3f
tags: [native, skia, rich-text, page, layout, tables]
summary: >
  Page on the Skia renderer now lays tables out as Chromium's automatic table
  layout does, finds its way around them with the mouse and arrow keys, and
  — in both renderers — Tab moves between cells and indents list items.
---

The previous step drew everything in a Page document that stacks: paragraphs,
lists, quotes, code. Tables are the first thing that does not. Two cells side
by side broke three assumptions the native document had made since its first
day: that a paragraph's width is known before anything is shaped, that the
paragraph under a pointer is the one whose top is nearest above it, and that
Down means "the next paragraph".

![Browser Page above, Skia Page below: the same two tables, a header row
and a wrapping cell](assets/page-on-skia-tables/compare-tables.png)

## Columns from their content

Chromium sizes Page's tables with the automatic table layout. Every column has
a min-content width (its longest word) and a max-content width (its longest
line), each the widest of its cells. If every column fits at its widest, that
is the table. If even the narrowest do not fit, those. Otherwise each column
grows from its narrowest towards its widest in proportion to how much it could
use. In the fixture the three columns come out at 32.45, 597.53 and
42.02px; the long cell wraps to two lines and the "Para one / Para two" cell
to four.

That needs widths before layout and layout before widths, so the profile now
builds twice. The first pass makes every cell as wide as the table could be
and shapes each cell's paragraphs to read their intrinsic widths; the second
builds again with the columns. Each cell is its own block formatting context
— margins stay inside it — and its content sits in the middle of the row.

The vertical places matched Chromium to the hundredth on the first run. The
horizontal ones did not quite, and the reason was the same SkParagraph quirk
the last step met: letter spacing. The editor shapes every paragraph with a
zero-width character at the end, so the caret has somewhere to stand after
the last letter, and that character gets letter spacing too, adding 0.42px
to every intrinsic width. Measuring without it looked like the fix. It made
the long cell wrap to five lines: SkParagraph shifts each line right by half
the letter spacing, so a word no longer fits a column of exactly its own
width. With the terminator the columns are 0.42px wider than Chromium's and every
line breaks where Chromium breaks it, which is the better of the two wrongs
until the Skia patch removes the shift.

## Where the pointer is

Hit testing used to binary-search paragraph tops. In a table that picks the
wrong cell: in the second row "Short" is a single line centred in an 84px
row, and a click below it lands nearer the long cell's paragraph than its own.
Each cell's paragraphs now carry their cell's row band as a hit area: a point
inside a cell reaches that cell, and only outside every cell does "nearest"
apply. Down got the same treatment. It goes to the nearest line wholly below,
and among cells side by side to the one under the caret's x, so Down from a
header cell goes to the cell beneath it, not the cell beside it.

## Tab

Tab in a list item should indent it, and in a table it should move to the next
cell. Neither renderer did either: `RichTextEditor` declares Tab as focus
traversal, so it never reached the document. The fix is shared. A
renderer-neutral function decides what Tab means at the selection, the
innermost of a list item and a table cell winning. The editor widget asks its
renderer from its own key handler and consumes the key only when the
document took it. Past the last cell, or anywhere else, Tab still moves the
focus on, so the editor never traps the keyboard. The same raw Tab key, sent
over CDP to browser Page and over SDL to the native desktop, gives the same
three selections and the same indented list.

## Lessons

- **Two passes are honest; guessing is not.** Table layout really does need
  widths before shaping and shaping before widths. Building twice is
  simpler than any clever single pass, and it is what Chromium does too.
- **"Nearest" needs to know about containers.** Distance to text is the wrong
  metric as soon as a container is bigger than its text. Give the paragraph
  the box it lives in.
- **When two fixes are wrong, keep the one whose error you can name.** A
  0.42px wider column is a number in a test. A cell that wraps to five lines
  is a different document.
