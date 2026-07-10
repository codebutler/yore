# Page (toolkit)

**Shows:** The rich-text word processor ported to sdk/gui — two format
cb-toolbars (block/font/size selects + B/I/U/S̶ + sub/superscript + a color
slot; align/lists/indent + link/FancyText/Clipart + undo/redo + find/print),
the contenteditable editor, and the cb-statusbar (word/char/reading-time counts
left, path right). The editor + all execCommand/Range/sanitize/print/link/
fancytext/clipart/find/float logic live in the `page-window.ts` DOM driver,
which adopts the rich-text content sheet into the window's shadow root.
Pixel-faithful to the classic app.
**Area:** js/apps/page/ (view.ts + page-window.ts + index.ts + page-model.ts)
**Used in:** PR (page port) · #420
**Captured:** 2026-07-10

<table><tr>
<td><b>Before (classic)</b><br><img src="./page-before.png" width="380"></td>
<td><b>After (toolkit)</b><br><img src="./page-after.png" width="380"></td>
</tr></table>

**Functional proof** — typed a paragraph, applied **Bold** via the toolbar
button (execCommand over the live selection), and a **Heading 1** via the block
Select (which then reflects "Heading 1" for the caret); statusbar tracks
"7 words · 37 chars · <1 min":

![Page with a bold paragraph and a styled H1 heading](./page-typed.png)
