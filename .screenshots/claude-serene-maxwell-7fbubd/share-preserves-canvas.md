# Starting a Paint Collab session preserves the canvas

**Shows:** Before/after starting a Collab (share) session with existing artwork (red rectangle + green circle). Before, the canvas was wiped to blank white on share; after, the artwork is preserved (and seeded to peers as a baseline image stroke).
**Area:** js/apps/paint/ (index.js prepCanvas/beginSharingHost, strokes.js)
**Used in:** PR (share preserves canvas fix)
**Captured:** 2026-06-21

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td><img src="./share-preserves-canvas-before.png" alt="Canvas wiped blank on share"></td>
<td><img src="./share-preserves-canvas-after.png" alt="Artwork preserved on share"></td>
</tr>
</table>
