# Archiver — classic vs toolkit port

**Shows:** Archiver browsing `sample.zip` (a `src/` folder + `README.md`) —
toolbar, in-archive breadcrumb, entry table, status bar. Left: classic
`template.html`/`style.css` app (rev 9715140b). Right: the sdk/gui toolkit
port.

**Area:** `js/apps/archiver/`
**Used in:** epic #420 Wave 2 · commit (see branch `work-archview`)
**Captured:** 2026-07-09

<table>
<tr><th>Classic</th><th>Toolkit port</th></tr>
<tr>
<td><img src="./archiver-classic.png" alt="Classic Archiver" width="420"></td>
<td><img src="./archiver-port.png" alt="Toolkit Archiver" width="420"></td>
</tr>
</table>

Pixel diff: 2.35% (7460 / ~316800 px) — a uniform few-px vertical offset
starting at the path bar (the custom `toolButton()` icon-over-label recipe
in `view.ts` doesn't reproduce the classic `.arc-tool` box model to the
sub-pixel, so the toolbar row lands a couple of px taller/shorter and every
row below cascades by that offset). Not chased to a literal 0px given the
scope of this pass — logged as a follow-up rather than blocking the port;
every other row/column position, icon, and label matches.
