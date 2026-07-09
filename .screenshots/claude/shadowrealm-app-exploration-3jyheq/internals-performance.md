# Internals — Performance tab (toolkit port)

**Shows:** CPU frame-time + Memory panels: 72px live meter, 60s spark chart, numeric strip (Canvas widget over the sys-host.js rAF sampler).
**Area:** js/apps/internals/
**Used in:** PR #430 · epic #420 Wave 2 (internals toolkit port)
**Captured:** 2026-07-09 — structural layout identical to classic; 432 residual differing pixels confined to the LIVE meter/spark canvas contents (rAF frame timings — unpinnable), verified by eyeball

![Internals Performance tab](./internals-performance.png)
