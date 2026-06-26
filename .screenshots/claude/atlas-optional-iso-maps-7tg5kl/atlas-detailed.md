# Atlas — base vs. detailed (optional "Atlas Data" disc)

**Shows:** Before/after of the same lower-48 framing. Left = vendored base map (us.json). Right = the optional **Atlas Data** disc installed via the toolbar database button (lit): all 51 US states/territories, 554 lakes (vs 72), 9,164 roads (vs 2,165), 769 cities (vs 97). The renderer is agnostic — same code, richer dataset read off the mounted disc.
**Area:** js/apps/atlas/ · js/apps/atlas/data-source.js · scripts/build-atlas-data-iso.mjs
**Used in:** PR (atlas-data optional disc) · branch claude/atlas-optional-iso-maps-7tg5kl
**Captured:** 2026-06-26

<table>
<tr><th>Base (us.json fallback)</th><th>Detailed (Atlas Data disc)</th></tr>
<tr>
<td><img src="./atlas-base.png" alt="Atlas base map"></td>
<td><img src="./atlas-detailed.png" alt="Atlas detailed map"></td>
</tr>
</table>
