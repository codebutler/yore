# Inactive-window controls act without focusing

**Shows:** Clock window focused (solid titlebar) while the unfocused Calc window's close control still lights up on hover (× glyph) — its close/minimize/collapse controls now act on the background window without raising or focusing it, matching macOS.
**Area:** js/components/cb-window.js (`_wireActivation`)
**Used in:** commit pending
**Captured:** 2026-06-21

![Focused Clock beside an unfocused Calc whose hovered close control is lit](./inactive-window-controls.png)
