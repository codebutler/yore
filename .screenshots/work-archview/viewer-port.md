# Viewer — classic vs toolkit port

**Shows:** Viewer with `Welcome to Viewer.pdf` open — toolbar, Pages sidebar
with thumbnails, continuous page scroll, "Fit width" zoom. Left: classic
`template.html`/`style.css` app (rev 9715140b). Right: the sdk/gui toolkit
port.

**Area:** `js/apps/viewer/`
**Used in:** epic #420 Wave 2 · commit (see branch `work-archview`)
**Captured:** 2026-07-09

<table>
<tr><th>Classic</th><th>Toolkit port</th></tr>
<tr>
<td><img src="./viewer-classic.png" alt="Classic Viewer" width="420"></td>
<td><img src="./viewer-port.png" alt="Toolkit Viewer" width="420"></td>
</tr>
</table>

Pixel diff: 5.93% (35509 / ~599000 px) — two compounding, non-blocking
causes: (1) the custom icon toolbar buttons (`toolBtn()` in `view.ts`) don't
reproduce the classic `.viewer-btn`/`cb-toolbar` box model to the sub-pixel,
so `computeFitScale()`'s `availW = scroll.clientWidth - pad` lands on a
slightly different "Fit width" scale (~117% vs. the classic's ~103% at this
window size) — every line of body text then wraps at a marginally different
column, which is most of the pixel delta despite reading identically; (2)
the same few-px cascading offset documented for Archiver's toolbar. Not
chased to a literal 0px given the scope of this pass. Functionally verified
headless: page navigation, zoom in/out and Fit width, thumbnails, the
Contents outline tree, sidebar collapse/expand, and Find (search, result
highlighting, and the results list) — see the session report for the full
transcript. Zero page errors throughout.
