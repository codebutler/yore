# Phase 4c — Wayland auto-start from Start menu

**Shows:** A single click on Start → System → "Wayland Eyes" from a cold pc start (Linux not running) boots the guest kernel, starts waylandproxyd, and renders the wl-eyes guest Wayland app as a cb-window titled "WAYLAND". The "Starting Linux and Wayland Eyes…" toast is visible in the bottom right confirming the auto-boot affordance. The WAYLAND taskbar button is present.
**Area:** js/apps/wl-eyes/, js/linux/kernel-service.js, js/apps/linux/index.js, js/app-registry.js
**Used in:** Phase 4 M2 — wayland-phase2 branch
**Captured:** 2026-06-19

![Start menu click auto-boots Linux and launches wl-eyes](./4c-autostart-launch.png)
