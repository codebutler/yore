# Atlas — Detailed Terrain disc (before / after)

**Shows:** Deep zoom on the mid-Atlantic / Chesapeake Bay coast. BEFORE, the
base map's coastline is the coarse us.json state polygons — a blocky bay and
peninsula, no inlets, no rivers. AFTER installing the optional "Detailed
Terrain" disc (worldwide Natural Earth 10m, streamed per-viewport), the bay
renders in full — every inlet, the Delmarva peninsula, barrier islands, and the
Potomac/Rappahannock/York/James river mouths.
**Area:** js/apps/atlas/ (tiled-source.js polygon decode + renderer + atlas-terrain disc)
**Used in:** PR (pending) · commit (pending)
**Captured:** 2026-07-01

<table>
<tr><th>Before (base coastline)</th><th>After (detailed terrain)</th></tr>
<tr>
<td><img src="./terrain-off.png" width="400"></td>
<td><img src="./terrain-on.png" width="400"></td>
</tr>
</table>
