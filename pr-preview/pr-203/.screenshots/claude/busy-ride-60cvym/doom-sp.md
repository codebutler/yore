# DOOM single-player with a PWAD present in /Home/Games

**Shows:** DOOM (shareware) running after scanning /Home/Games for user WADs; the seeded PWAD is correctly ignored on shareware ("You cannot -file…" guard) with a console hint. The partial-viewport rendering is the pre-existing known render bug (identical without this change). 
**Area:** js/apps/doom/engine.js, js/wasm-fs/
**Used in:** PR #203 · commit 03a6fc72
**Captured:** 2026-06-11

![DOOM running](./doom-sp.png)
