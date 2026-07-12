# Filer browsing the running guest's filesystem at /Linux

**Shows:** Filer with the /Linux removable volume in the sidebar (bin, etc,
home, nix, run…) navigated to `/Linux/run/current-system/sw/share/applications`
— a path that only exists through two symlink hops (`/run/current-system` →
the store system profile, `sw/share` → a relative store link), resolved by the
guest-9p client's symlink-splice walk. 10 `.desktop` entries listed live over
the reverse-9P connection.
**Area:** js/vfs/backends/guest-9p.js, js/linux/guest-fs.js
**Used in:** the issue #472 PR · commit 063ad8c2
**Captured:** 2026-07-12 · `scripts/e2e/guest-fs-shot.mjs`

![Filer browsing /Linux/run/current-system/sw/share/applications](./filer-linux-mount.png)
