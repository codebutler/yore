# Teapot

The Utah teapot — the standard 3D graphics demo object since 1975 — spinning
on a lit turntable.

## What you're looking at

Martin Newell modeled the teapot at the University of Utah as 32 bicubic
Bézier patches over 302 control points. That dataset is what Teapot draws:
each patch is tessellated into a triangle mesh, lit with a key light and a
cool fill, and rendered with WebGL off the main thread so the desktop stays
responsive.

## Controls

| Input             | Action                             |
| ----------------- | ---------------------------------- |
| Drag              | Orbit the teapot (turn and tilt)   |
| Resize the window | The view re-fits to the new size   |

The teapot keeps spinning on its own; dragging adds to the turn.
