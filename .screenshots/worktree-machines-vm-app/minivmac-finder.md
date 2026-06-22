# Mini vMac — System 6.0.8 booted to the Finder

**Shows:** A real 68k Macintosh (System 6.0.8, Mac Plus) booted to the Finder
desktop — white menu bar (Apple / File / Edit / View / Special), grey stipple
desktop, the "System Startup" floppy icon, and the Trash — rendered to a canvas
in the browser, with the emulator running **off the main thread** in a Web
Worker via the new `js/wasm-worker/` harness. Upscaled 3× nearest-neighbor for
legibility (native is 512×342 1-bit).
**Area:** vendor/minivmac/ (engine + ROM + disk) · js/wasm-worker/ (harness) · js/apps/machines/backends/minivmac.js
**Used in:** PR #255 (Machines) · Mini vMac backend — boot proof
**Captured:** 2026-06-21

![Mini vMac System 6.0.8 Finder](./minivmac-finder.png)
