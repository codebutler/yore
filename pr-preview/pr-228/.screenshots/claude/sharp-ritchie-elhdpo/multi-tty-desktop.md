# Linux multi-tty — two terminals on one kernel

**Shows:** Two LINUX terminal windows side by side on the pc desktop, each an independent shell on the SAME singleton linux-wasm kernel — the left is `/dev/hvc0` (carrying the boot log), the right is `/dev/hvc1`. Each ran `tty` to print its own console. Two LINUX entries sit in the taskbar.
**Area:** js/apps/linux/, js/linux/ (kernel-service + boot console seam), vendor/linux-wasm/ (hvc multi-console patch)
**Used in:** PR #105 · ticket #74 §13.1
**Captured:** 2026-06-10

![Two independent Linux terminals (hvc0 + hvc1) on one kernel](./multi-tty-desktop.png)
