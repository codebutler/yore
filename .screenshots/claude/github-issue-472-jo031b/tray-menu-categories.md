# Linux tray menu — Applications category submenus off the live /Linux mount

**Shows:** The Linux tray menu's new Applications submenu, read live off the
/Linux guest-fs mount: category subfolders (Games, Accessories, Graphics,
Other — from each entry's `Categories=` field) with the Games flyout open
(Klotski, Mahjongg, Mines, Sudoku). The guest side is simulated in-browser
(vendored 9P server over a Nix-shaped MemVfs dialing into the real
`serveGuestFs`), so everything from the vsock accept through the menu is the
real production path.
**Area:** js/apps/linux/, js/linux/guest-fs.js, js/vfs/backends/guest-9p.js
**Used in:** the issue #472 PR · commit 063ad8c2
**Captured:** 2026-07-12 · `scripts/e2e/guest-fs-shot.mjs`

![Linux tray menu with Applications category submenus](./tray-menu-categories.png)
