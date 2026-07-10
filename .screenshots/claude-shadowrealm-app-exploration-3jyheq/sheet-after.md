# Sheet (toolkit)

**Shows:** The spreadsheet ported to sdk/gui — the format cb-toolbar (cell-ref
readout, bold/italic, align, number/currency/percent, the inert row/col
insert-delete cluster, FancyText/Clipart), the `fx` formula bar, the `<table>`
grid, and the cb-statusbar (cell count left, path right). The grid, the
floating-image overlay, and ALL cell/selection/edit/fill/resize/formula logic
live in the `sheet-window.ts` DOM driver behind grid + formula `.hostEl()` hosts,
which adopts the grid content sheet into the window's shadow root. Pure logic
(A1 addressing, value formatting, CSV export, normalization) is in
`sheet-model.ts`; formula.js/overlay.js/share.js stay .js. The shot proves a
live session: A1=10 (bold via the toolbar button — pressed state), A2=5, and
B1=`=A1+A2`→15. Pixel-faithful to the classic app.
**Area:** js/apps/sheet/ (view.ts + sheet-window.ts + index.ts + sheet-model.ts)
**Used in:** PR (sheet port) · #420
**Captured:** 2026-07-10

<table><tr>
<td><b>Before (classic)</b><br><img src="./sheet-before.png" width="380"></td>
<td><b>After (toolkit)</b><br><img src="./sheet-after.png" width="380"></td>
</tr></table>
