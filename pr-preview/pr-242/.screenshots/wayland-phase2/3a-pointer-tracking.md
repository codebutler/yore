# 3a — Wayland input forwarding: pupils track the cursor

**Shows:** One guest `wl-eyes` toplevel in a pc cb-window, captured at two cursor
positions. Left: real DOM `pointermove` dispatched on the surface canvas at the
top-left → both pupils point up-left. Right: cursor at bottom-right → pupils
moved down-right. The motion is forwarded cb-window-canvas → Greenfield via
`session.userShell.actions.pointerMotion(surface, x, y)` (surface-local coords),
proving first-class pointer input through `js/linux/wayland-compositor.js`.
**Area:** js/linux/wayland-compositor.js (input forwarding)
**Used in:** Phase 3 / 3a · commit c65af54c
**Captured:** 2026-06-19

![wl-eyes pupils tracking two cursor positions](./3a-pointer-tracking.png)
