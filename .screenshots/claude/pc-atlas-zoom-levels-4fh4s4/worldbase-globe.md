# Atlas base — global boundaries (before / after)

**Shows:** Zooming the base map out past the US. BEFORE, everything outside the
lower-48 was blank water (the base only had US geometry). AFTER, the bundled
simple global boundaries layer (world.json — NE 110m land, country borders,
lakes, rivers; ~255 KB) draws the whole continent. Detailed sharpen-on-zoom
coastline/lakes/rivers is a separate on-demand streaming disc (next PR).
**Area:** js/apps/atlas/
**Used in:** PR (pending) · commit (pending)
**Captured:** 2026-07-01

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td><img src="./worldbase-globe-before.png" width="400"></td>
<td><img src="./worldbase-globe.png" width="400"></td>
</tr>
</table>
