---
title: "A Table Pasted Between Paragraphs"
date: 2026-10-14T13:10:41Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_3eab2a32-a9f6-4769-8153-2268548eaa3d
pr: https://github.com/codebutler/yore/pull/1694
tags: [page, rich-text, paste]
summary: >
  Paste a spreadsheet into Page and the table landed inside the paragraph
  the caret was in, as `<p><table>…</table>Start</p>`. That is what DOM
  Range.insertNode does, and what no browser's paste does. Paste now splits
  the paragraph around pasted blocks, in both renderers at once.
---

Step 5 of the Page-on-Skia work taught Page to normalize foreign paste.
Google Sheets' HTML arrives in Page's own vocabulary, with merged cells kept.
It also recorded an oddity: the table went *inside* the paragraph the caret
was in.

```html
<p><table>…</table>Start</p>
```

It looked fine in both renderers, because the parser forgives it. But it is
not a document a word processor makes. A reload kept it only because the
HTML parser is in quirks mode, and a paragraph holding a table is a trap
for every later edit.

The cause was a faithful port. The shared editing code's `replaceRichRange`
is a structural `Range.deleteContents()` plus `insertNode()`: given a caret
in a text node, it splits the text and inserts the new nodes right there.
That is the right primitive for typing and for inline objects. A browser's
*paste*, though, goes through `insertHTML`, which knows that a block cannot
live inside a paragraph and splits the paragraph instead.

So paste, and only paste, now does the same (`splitBlocks`). When the
inserted nodes include a block and their parent can't hold blocks, each
ancestor up to the nearest one that can (a cell, a list item, a quote, the
body) is split around them. Empty halves are dropped. Loose inline text
among the pasted blocks becomes a paragraph of its own. The caret goes to
the start of the second half. A table pasted at the start of "Start" now
gives:

```html
<table>…</table><p>Start</p>
```

Because the editing owner is shared, both renderers changed at once. Browser
Page's real paste event and native Page's Cmd+V from the macOS pasteboard
end in the same document.

![The pasted sheet in native Page: the table, then the "Start" paragraph below it.](assets/a-table-pasted-between-paragraphs/native.png)

The lesson is small. A primitive that is right for one command can be wrong
for another. Paste isn't "insert at the caret": it is "insert the way the
document's structure allows".
