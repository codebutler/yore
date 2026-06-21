# Wayland 4a — launch wl-eyes from the pc UI

**Shows:** wl-eyes rendered as a first-class pc cb-window ("WAYLAND", with a
taskbar entry), launched entirely from the UI — NO manual guest-shell typing.
The Linux app was opened via the registry (= a Start-menu launch), then the
"Wayland Eyes" tray-menu item / published `launchGuestApp("wl-eyes")` intent
fired: it auto-started `waylandproxyd` (M1) and the client (M2), whose toplevel
the host Greenfield compositor maps to this cb-window.
**Area:** js/apps/linux/ · js/linux/kernel-service.js · js/linux/wayland-compositor.js
**Used in:** Wayland Phase 4a · commit 1cff6b0c
**Captured:** 2026-06-19

![wl-eyes launched from the pc UI, rendered in a cb-window](./4a-launch-from-ui.png)
