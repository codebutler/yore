# CSD window — white-box (double-frame) fix (#105)

**Shows:** A guest GTK CSD window draws its own frame + drop-shadow inside a buffer
that carries transparent margins. Before, the cb-window's own
`background`/`border`/`box-shadow` showed through those margins as a white frame
around the guest window (the "white box"). After, the compositor shell tags the
window `.wl-csd` and `css/cb-window.css` zeroes the host chrome, so the transparent
margin reveals the desktop instead. Captured against a synthetic CSD buffer
(transparent 24px margin + blue inner + white headerbar strip) over the desktop
wallpaper — `scripts/linux-demo/csd-frame.mjs`.

**Area:** css/cb-window.css · js/linux/wayland-compositor.js
**Used in:** PR #TBD · commit TBD
**Captured:** 2026-06-28

<table>
<tr><th>Before — white frame around the guest window</th><th>After — transparent margin reveals the desktop</th></tr>
<tr>
<td><img src="./white-box-before.png" alt="control cb-window: blue inner with a white frame + drop-shadow margin"></td>
<td><img src="./white-box-after.png" alt="wl-csd cb-window: blue inner, margin shows the desktop wallpaper, no frame"></td>
</tr>
</table>
