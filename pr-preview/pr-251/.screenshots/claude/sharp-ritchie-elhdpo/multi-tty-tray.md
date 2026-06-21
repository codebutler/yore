# Linux tray menu (singleton kernel service)

**Shows:** The Linux app's system-tray menu — "Linux kernel" header, **New Terminal**, **Shut Down Linux**. The tray icon keeps the kernel resident as a background service after every window closes (booting is expensive); New Terminal opens another window on the same kernel, Shut Down stops it.
**Area:** js/apps/linux/ (tray + lifecycle)
**Used in:** PR #105 · ticket #74 §13.1
**Captured:** 2026-06-10

![Linux tray menu: New Terminal / Shut Down Linux](./multi-tty-tray.png)
