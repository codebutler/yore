# Open With ▸ — secondary handler, no default

**Shows:** File context menu for a `.zip` (which has no default opener) with the new
"Open With ▸" submenu revealing a single secondary handler. Here Viewer is stubbed in
at runtime via `secondaryOpens: [{ type: 'file', ext: ['zip'] }]` to stand in for the
real DOSBox consumer (which lands with #113) — this is the exact zip→archive-handler case
the ticket describes.
**Area:** js/file-opener.js · js/file-handlers.js · js/icon-menu.js
**Used in:** issue #114 · commit (pending)
**Captured:** 2026-06-10

![Open With submenu on a zip showing a single secondary handler](./open-with-zip.png)
