# Linux /Ctl — post a desktop notification

**Shows:** `echo Build finished — 3 warnings > /mnt/pc/Ctl/notify` in a Linux terminal pops a themed desktop toast (bottom-right). The `/Ctl` device's `notify` node → the new `js/notify.js` toast helper.
**Area:** js/notify.js, js/vfs/backends/ctl-device.js, js/apps/linux/ (seams)
**Used in:** PR #105 · ticket #74 §10 (Phase D)
**Captured:** 2026-06-10

![A desktop toast posted from inside Linux via /Ctl/notify](./linux-ctl-notify.png)
