# calc Button widget — hover state, before/after CSS re-back

**Shows:** the calc app's digit "7" `Button` widget at rest and hovered, JS-composed
inline-style era (before) vs real-CSS `:hover` era (after) — byte-identical
computed `background-color` (`rgba(40, 70, 140, 0.1)`) in both.
**Area:** sdk/gui/toolkit.ts (Widget pseudo-state machinery)
**Used in:** PR 1.0b (re-back widget states onto CSS) · commit TBD
**Captured:** 2026-07-12

<table>
<tr><th>before (inline-style)</th><th>after (real CSS)</th></tr>
<tr>
<td><img src="./calc-button-hover.png" alt="calc button hover, before and after, side by side" /></td>
</tr>
</table>

![calc button hover before/after](./calc-button-hover.png)
