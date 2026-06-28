# v86 saved-state restore — fixed

**Shows:** A v86 (x86) guest restored from a saved snapshot via the `initial_state` config option, rendering SeaBIOS output to the canvas after boot. Before the fix this boot failed with `Cannot read properties of undefined (reading 'restore_state')`.
**Area:** js/apps/machines/backends/v86-worker.js
**Used in:** machines boot-failure fix · branch claude/machines-boot-failure-fcv81s
**Captured:** 2026-06-28

![v86 guest restored from saved state, SeaBIOS rendering](./v86-restore-fixed.png)
