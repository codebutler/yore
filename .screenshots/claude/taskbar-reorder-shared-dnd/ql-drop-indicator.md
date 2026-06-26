# Quick Launch drag-reorder drop indicator

**Shows:** Dragging the Surf pin over the right half of the Calc pin in the
Quick Launch strip. The accent-colored vertical bar on Calc's right edge is the
`.drop-after` drop indicator — the same edge-line system the task-button strip
uses — previewing that Surf will land after Calc. Half-of-target hit-testing
also makes rightward / move-to-end drags work (the old before-only logic
couldn't move a pin right).

**Area:** js/taskbar/drag-reorder.js (shared), js/taskbar/quick-launch.js, css/cb-taskbar.css
**Used in:** PR (pending) · commit (pending)
**Captured:** 2026-06-26

![Quick Launch drop indicator bar after the Calc icon](./ql-drop-indicator.png)
