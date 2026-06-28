# Atlas 1992 — national view (streaming PMTiles)

**Shows:** The 1992 TIGER edition at the national/continental view. Loads instantly — only primary roads (interstates) stream in at this zoom (visible as the dark cluster over Connecticut, the only state in the test fixture). Before the fix this view loaded the entire whole-array national road network at once and froze.
**Area:** js/apps/atlas/ (data pipeline: scripts/atlas/build-tiger-edition.mjs)
**Used in:** PR — atlas large-dataset streaming fix
**Captured:** 2026-06-28

![Atlas 1992 national view](./atlas-1992-national.png)
