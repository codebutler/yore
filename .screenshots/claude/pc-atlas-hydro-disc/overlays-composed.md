# Atlas — terrain + hydrography overlays composing

**Shows:** Both streamed overlays enabled at once around Washington, D.C.: the
worldwide terrain disc supplies the detailed Chesapeake Bay water/land while
the US hydrography (NHD) disc supplies the full creek network — composed by the
generic per-layer provider selection (finest loaded provider wins for
lines/land; polygon water composes across providers).
**Area:** js/apps/atlas/ (generic ds.overlays rendering)
**Used in:** PR #406 · commit (pending)
**Captured:** 2026-07-01

![Terrain and NHD overlays composed](./overlays-composed.png)
