# Calendar — sdk/gui toolkit port (before / after)

**Shows:** The Calendar main window (month view, mini-month, category filter) and
the event editor, classic vs. the toolkit port. The toolbar now uses text view
tabs (Month/Week/Day/Agenda) plus a period title instead of the classic icon-only
tabs; the rail, grids, and editor form are visually faithful.
**Area:** js/apps/calendar/ (ported off template.html + style.css onto sdk/gui)
**Used in:** PR (epic #420 / task #64) · commit — see PR body
**Captured:** 2026-07-10

## Main window

<table>
<tr><th>Before (classic)</th><th>After (toolkit)</th></tr>
<tr>
<td><img src="./calendar-before.png" alt="Classic Calendar main window" /></td>
<td><img src="./calendar-after.png" alt="Toolkit Calendar main window" /></td>
</tr>
</table>

## Event editor

<table>
<tr><th>Before (classic)</th><th>After (toolkit)</th></tr>
<tr>
<td><img src="./calendar-editor-before.png" alt="Classic Calendar event editor" /></td>
<td><img src="./calendar-editor.png" alt="Toolkit Calendar event editor" /></td>
</tr>
</table>
