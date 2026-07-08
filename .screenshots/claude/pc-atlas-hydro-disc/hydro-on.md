# Atlas — US Hydrography disc (before / after)

**Shows:** The Potomac watershed around Washington, D.C. BEFORE, the map has
only highways and a couple of major rivers. AFTER installing the optional "US
Hydrography" disc (USGS NHD, streamed per-viewport), the full dendritic stream
network renders — every creek, tributary, and waterbody. This is the second,
composable overlay ("zoom to the creek") on top of the base/terrain layers.
**Area:** js/apps/atlas/ (tiled-source polygon+line decode, hydroTiled overlay, atlas-hydro disc)
**Used in:** PR (pending) · commit (pending)
**Captured:** 2026-07-01

<table>
<tr><th>Before (base only)</th><th>After (US hydrography / NHD)</th></tr>
<tr>
<td><img src="./hydro-off.png" width="400"></td>
<td><img src="./hydro-on.png" width="400"></td>
</tr>
</table>
