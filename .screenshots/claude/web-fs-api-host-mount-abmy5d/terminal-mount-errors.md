# `umount` + error paths in the PC shell

**Shows:** `umount "/Sample Disc"` / `umount "/Host Folder"` ejecting silently (gone from the next `mount` listing), plus the error paths: missing iso, umount of a fixed mount
**Area:** js/host-commands.js, js/vfs/mounters.js, js/apps/terminal/desktop.js
**Used in:** PR #409 · commit c8fbfe66
**Captured:** 2026-07-08

![terminal umount and errors](./terminal-mount-errors.png)
