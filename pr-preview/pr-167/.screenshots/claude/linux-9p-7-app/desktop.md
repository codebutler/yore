# The Linux app on the pc desktop

**Shows:** Launching the **Linux** app (`openApp("linux")`) opens a terminal window titled "LINUX" where a real linux-wasm kernel boots — the log ends at `Run /init as init process` and the BusyBox `~ #` prompt. Taskbar shows the running LINUX window.
**Area:** js/apps/linux/, js/linux/ (session.js), js/apps/terminal/ (openWith seam)
**Used in:** PR #102 · ticket #74 V2
**Captured:** 2026-06-09

Driven headless via Playwright against the real pc desktop (`?user=test`).

![The Linux app booting in a terminal window on the pc desktop](./desktop.png)
