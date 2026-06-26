# Quick Launch icon click launches the app

**Shows:** Clicking the Calc icon in the taskbar Quick Launch strip. Before the
fix, the click does nothing (only the Stickies note window is open). After, the
Calc window opens.
**Area:** js/taskbar/index.js (taskbar drag-to-dock guard selector)
**Used in:** PR (pending) · commit (pending)
**Captured:** 2026-06-26

<table>
  <tr><th>Before (click does nothing)</th><th>After (Calc launches)</th></tr>
  <tr>
    <td><img src="./before.png" alt="Quick Launch click does nothing"></td>
    <td><img src="./after.png" alt="Quick Launch click opens Calc"></td>
  </tr>
</table>
