# Burst — boolean path ops

**Shows:** Subtract of an ellipse from a rectangle — the two selected shapes
collapse into one "Compound" path with a circular bite taken out of the
corner. Union / Subtract / Intersect / Exclude live in the Combine section of
the multi-select Properties panel; results are stored as an even-odd
multi-ring path (so subtract holes render correctly).
**Area:** js/apps/burst/, vendor/polygon-clipping/
**Used in:** PR #283 · commit pending
**Captured:** 2026-06-23

![Burst boolean ops — rectangle minus ellipse = compound path with a notch](./burst-boolean.png)
