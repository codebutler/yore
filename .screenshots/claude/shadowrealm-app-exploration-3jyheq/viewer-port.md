# Viewer — classic vs toolkit port

**Shows:** Viewer with `Welcome to Viewer.pdf` open — toolbar, Pages sidebar
with thumbnails, continuous page scroll, "Fit width" zoom. Left: classic
`template.html`/`style.css` app (rev 9715140b). Right: the sdk/gui toolkit
port.

**Area:** `js/apps/viewer/`
**Used in:** PR #430 · epic #420 Wave 2
**Captured:** 2026-07-09

<table>
<tr><th>Classic</th><th>Toolkit port</th></tr>
<tr>
<td><img src="./viewer-classic.png" alt="Classic Viewer" width="420"></td>
<td><img src="./viewer-port.png" alt="Toolkit Viewer" width="420"></td>
</tr>
</table>

The port shot is post-review: the initial port had two real layout bugs the
review caught and fixed. (1) `Input`'s default `grow()` beat the page field's
`.w(46)` inside the flex `Toolbar`, stretching it across the bar —
`.flexNone()` restores the compact box. (2) the scroll pane (a `.grow()` flex
item) had no `.minW(0)`, so flex `min-width: auto` pinned it at the rendered
page width — the sidebar opening never shrank the scroll host, the
ResizeObserver never fired, and the stale sidebar-collapsed fit scale (~117%
vs the classic's ~103%) overflowed the page 200px past the right edge. With
both fixed, "Fit width" lands on the classic's scale and line wrap matches.
Functionally verified headless: page navigation, page-number commit, zoom /
Fit width, thumbnails, the Contents outline tree, sidebar collapse/expand,
and Find (2 matches for "zoom", auto-focused field). Zero page errors.
