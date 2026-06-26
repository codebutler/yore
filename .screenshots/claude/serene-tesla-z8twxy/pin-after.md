# Playlist height pins to the column

**Shows:** The right-docked Playlist's height tracks the Amp+Viz column. Collapsing Amp shrinks the column, and the Playlist's bottom follows it up (12 rows → 7), staying glued to the column bottom above the wider Sequencer.
**Area:** js/components/cb-window.js (fitColumnHeight / columnMembersFor), js/apps/amp/index.js
**Used in:** branch claude/serene-tesla-z8twxy
**Captured:** 2026-06-26

<table>
<tr><th>Before (Amp open)</th><th>After (Amp collapsed)</th></tr>
<tr>
<td><img src="./pin-before.png" alt="Playlist full height beside Amp+Viz"></td>
<td><img src="./pin-after.png" alt="Playlist shrunk to match collapsed column"></td>
</tr>
</table>
