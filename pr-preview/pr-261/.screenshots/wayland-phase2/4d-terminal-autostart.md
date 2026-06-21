# Phase 4d — Terminal auto-start Wayland session

**Shows:** wl-eyes running from a guest Terminal Linux shell without any manual `export` commands or manual `waylandproxyd` start. The env vars `WAYLAND_DISPLAY=wayland-0` and `XDG_RUNTIME_DIR=/tmp` were automatically injected by `openConsole()` via the prompt-watcher helper; `waylandproxyd` was started automatically as a side-effect of `openConsole()`. The user only typed `wl-eyes &`.
**Area:** js/linux/kernel-service.js
**Used in:** PR wayland-phase2 · commit (see git log)
**Captured:** 2026-06-19

<table>
<tr>
<th>Full desktop</th>
<th>wl-eyes window</th>
</tr>
<tr>
<td><img src="./4d-terminal-autostart.png" alt="Desktop with wl-eyes visible"></td>
<td><img src="./4d-terminal-autostart-win.png" alt="wl-eyes cb-window close-up"></td>
</tr>
</table>
