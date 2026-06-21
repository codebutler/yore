# 3b — Wayland window lifecycle: × closes the guest client

**Shows:** The pc desktop AFTER clicking the cb-window × on the wl-eyes window.
The window is gone (count 1 → 0). The × routes through the window's
`_closeAction` override → `session.userShell.actions.closeClient({ id })`, which
exits the guest client; Greenfield's `surfaceDestroyed` then tears down the pc
window via `closeWindow`. Verified in two harness runs:
`WIN-COUNT-AFTER-CLOSE> 0` and `CLOSE> {"before":1,"after":0}`.
**Area:** js/linux/wayland-compositor.js (lifecycle: close / destroy / title / activation)
**Used in:** Phase 3 / 3b · commit c65af54c
**Captured:** 2026-06-19

![empty desktop after closing the wl-eyes window](./3b-lifecycle.png)
