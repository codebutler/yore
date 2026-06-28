# Genie minimize — capture-blank flicker fix

**Shows:** The mid-capture frame of a genie minimize (held artificially long). BEFORE: the live window detaches into the off-DOM capture canvas and is unpainted, so it blinks out and the window behind shows through. AFTER: an opaque stand-in (matching the window's fill / radius / shadow) covers the footprint while the capture runs, so there's no see-through gap before the warp.
**Area:** js/window-actions.js (genieMinimize + makeWindowCover), js/html-canvas.js
**Used in:** PR (codebutler/pc) · branch claude/html-canvas-animation-flicker-tm8ss6
**Captured:** 2026-06-28

<table>
<tr><th>Before (window blinks out)</th><th>After (covered)</th></tr>
<tr>
<td><img src="./genie-before.png" width="420" alt="window vanished mid-capture, Tip window shows through"></td>
<td><img src="./genie-after.png" width="420" alt="opaque cover holds the window footprint during capture"></td>
</tr>
</table>
