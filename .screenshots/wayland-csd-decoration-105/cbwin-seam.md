# pc #105 — CSD windows mount with no pc titlebar (single decoration)

**Shows:** Two `noTitlebar` cb-windows (taskbar: CSD, CTRL) rendering with NO pc
titlebar — a guest CSD app gets only its own decoration, no double titlebar.
**Area:** js/linux/wayland-compositor.js (Wayland #105)
**Used in:** PR (codebutler/pc) · branch wayland/csd-decoration-105
**Captured:** 2026-06-27

Verified by `scripts/linux-demo/cbwin-primitives.mjs` (ALL PASS): (1) `noTitlebar`
→ no titlebar element; (2) `style.left/top` repositions the cb-window (what
`surfaceMoveRequested` does); (3) `[data-no-drag]` on the body canvas stops pc's
auto noTitlebar-drag from hijacking guest clicks; (4) without `data-no-drag` the
window DOES drag, proving the attribute does real work.

![two titlebar-less cb-windows on the pc desktop](./cbwin-seam.png)
