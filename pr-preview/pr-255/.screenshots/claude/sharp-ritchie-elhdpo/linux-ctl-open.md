# Linux /Ctl — launch a pc app from inside Linux

**Shows:** `echo calc > /mnt/pc/Ctl/open` typed in a Linux terminal launches the pc Calculator — a real desktop app opened from inside the guest, over 9P. The `/Ctl` device's `open` node routed `calc` → `openApp` (write acts).
**Area:** js/linux/ctl-mount.js, js/vfs/backends/ctl-device.js, js/apps/linux/ (seams)
**Used in:** PR #105 · ticket #74 §10 (Phase D)
**Captured:** 2026-06-10

![Launching Calc from inside Linux via /Ctl/open](./linux-ctl-open.png)
