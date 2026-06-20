# Greenfield web:// wl-eyes in a pc cb-window (Phase 2 / 2a smoke)

**Shows:** Greenfield's OWN prebuilt web:// wl-eyes sample rendered as real
pixels (two tracking eyes) inside a pc cb-window titled "WAYLAND" — no guest
Linux involved. The vendored Greenfield compositor (`vendor/greenfield/greenfield.mjs`)
booted in `floating` mode, the wl-eyes web app connected over MessagePort, and
its 360×220 Wayland surface was painted into the window's own `<canvas>` via the
`surfaceContentUpdated` → `drawImage(bitmap)` path. The faint desktop text
showing through is the wl-eyes alpha surface (transparent background).
**Area:** vendor/greenfield/, js/linux/wayland-compositor.js
**Used in:** PR (pending) · commit (see git log)
**Captured:** 2026-06-18

![Greenfield wl-eyes painting in a pc cb-window](./2a-greenfield-web-eyes.png)
