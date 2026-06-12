# Linux TIOCSWINSZ — terminal tracks the window size

**Shows:** A Linux terminal resized large on the desktop. Resizing the window
drives the renderer → `session.resize` → a shared winsize array the hvc driver
polls (`wasm_driver_hvc_winsize` → `__hvc_resize`), so the guest tty learns the
new geometry. The authoritative assertion is `scripts/linux-demo/resize.mjs`:
after resizing a console to 100×40, `stty size` reports `40 100`.
**Area:** vendor/linux-wasm/ (hvc winsize patch + runtime), js/linux/boot.js, js/linux/session.js
**Used in:** ticket #74 §13.1 (TIOCSWINSZ follow-up)
**Captured:** 2026-06-10

![A resized Linux terminal; the guest tty tracks the window size](./linux-resize.png)
