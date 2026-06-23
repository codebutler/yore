# Burst — stroke alignment (center / inside / outside)

**Shows:** Three identical 90×90 rectangles with a 10px stroke, differing only
in stroke alignment — red **center** (stroke straddles the edge), green
**inside** (stroke entirely within the box, reduced fill), blue **outside**
(stroke entirely outside the box, larger footprint). SVG centers strokes, so
inside/outside are rendered as a split fill + double-width stroke clipped
(inside) or masked out of the interior (outside).
**Area:** js/apps/burst/
**Used in:** PR #283 · commit pending
**Captured:** 2026-06-23

![Burst stroke alignment — center vs inside vs outside on identical rects](./burst-strokealign.png)
