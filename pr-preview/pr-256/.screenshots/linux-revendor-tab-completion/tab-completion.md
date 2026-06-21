# Linux terminal: tab completion working

**Shows:** The Linux guest shell (BusyBox ash) in a pc Terminal window after typing `ls /etc/prof` and pressing TAB — lineedit completed it to `ls /etc/profile`. Colored prompt (`root@(none):~#`) confirms the new store closure is in use.
**Area:** vendor/linux-wasm/ (re-vendored `store.json`), js/apps/terminal/
**Used in:** PR (re-vendor store closure with lineedit ash) · commit pending
**Captured:** 2026-06-20

![Linux terminal showing ls /etc/prof completed to ls /etc/profile via TAB](./tab-completion.png)
