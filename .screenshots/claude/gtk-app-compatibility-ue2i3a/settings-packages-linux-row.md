# Add/Remove Programs — Linux System entry

**Shows:** The Add/Remove Programs control panel with the **Linux System** entry listed first (penguin icon, owner "Linux", 93 MB, Install button), above the existing disc packages. `linux` is now a first-class channel row in `js/packages/registry.js` that the Linux app declares in its manifest `packages` — it flows through the generic `listPackages()` / `resolvePackageEntry()` / `ownerOfPackage()` path like every other channel package (no special-casing in the panel).
**Area:** js/packages/ + js/apps/linux/manifest.js + js/apps/settings-packages/
**Used in:** PR #395 · commit 78022696
**Captured:** 2026-06-29

![Add/Remove Programs showing the Linux System entry first in the list](./settings-packages-linux-row.png)
