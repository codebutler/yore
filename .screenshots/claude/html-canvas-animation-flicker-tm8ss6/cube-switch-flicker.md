# Virtual-desktop cube — capture-blank flicker fix

**Shows:** The mid-capture frame of the first desktop-cube capture (held artificially long). BEFORE: the whole #cb-screen detaches into the off-DOM capture canvas and is unpainted, so the entire screen flashes to the page void. AFTER: a full-screen cover (the last captured face of that desktop, or the wallpaper grid on the first-ever switch) hides the blank; the cube is primed with the FRESH face on top before the cover drops.
**Area:** js/virtual-desktops.js (switchToDesktop + makeDesktopCover + faceCache), js/html-canvas.js
**Used in:** PR (codebutler/pc) · branch claude/html-canvas-animation-flicker-tm8ss6
**Captured:** 2026-06-28

<table>
<tr><th>Before (whole screen → void)</th><th>After (wallpaper/face cover)</th></tr>
<tr>
<td><img src="./cube-before.png" width="420" alt="entire screen blanks to white void mid-capture"></td>
<td><img src="./cube-after.png" width="420" alt="wallpaper grid cover holds the screen during capture"></td>
</tr>
</table>
