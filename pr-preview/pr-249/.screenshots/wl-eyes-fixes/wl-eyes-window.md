# wl-eyes window sizing — clipped → framed to surface

**Shows:** A guest wl-eyes Wayland client (360×220 surface) in a pc cb-window.
Before, the window kept its 320×240 mount placeholder and the canvas overflowed
the smaller body → the right eye was clipped. After, the compositor frames the
window to the surface via the new `cb-window.setBodySize()` (the window owns its
chrome math), so both eyes are fully visible.

**Area:** js/linux/wayland-compositor.js, js/components/cb-window.js
**Used in:** PR (wl-eyes-fixes branch)
**Captured:** 2026-06-19

<table>
<tr><td><strong>Before — right eye clipped</strong></td><td><strong>After — framed to surface</strong></td></tr>
<tr>
<td><img src="./wl-eyes-before.png" alt="wl-eyes with the right eye clipped by the window edge"></td>
<td><img src="./wl-eyes-after.png" alt="wl-eyes with both eyes fully visible"></td>
</tr>
</table>
