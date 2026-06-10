# Open With ▸ DOSBox — secondary handler, no default

**Shows:** File context menu for a `.zip` (which has no default opener — zips otherwise
download) with the new "Open With ▸" submenu revealing DOSBox as a secondary handler.
This is the real wiring: DOSBox declares `secondaryOpens: [{ type: 'file', ext: ['zip'] }]`
in its manifest, and its `openFile` extracts the zip onto C: and drops to the prompt.
**Area:** js/file-opener.js · js/file-handlers.js · js/icon-menu.js · js/apps/dosbox/manifest.js
**Used in:** issue #114 · commit (pending)
**Captured:** 2026-06-10

![Open With submenu on a zip showing DOSBox](./open-with-zip.png)
