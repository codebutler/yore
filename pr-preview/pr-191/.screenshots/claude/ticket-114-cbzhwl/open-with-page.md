# Open With ▸ — default + secondary

**Shows:** File context menu for a `page` document with the new "Open With ▸" submenu.
Lists the default handler first ("Page (default)") followed by a secondary handler
(Text, stubbed at runtime via `secondaryOpens: ['page']`). Each row carries the owning
app's launcher glyph.
**Area:** js/file-opener.js · js/file-handlers.js · js/icon-menu.js
**Used in:** issue #114 · commit (pending)
**Captured:** 2026-06-10

![Open With submenu listing the default app plus a secondary handler](./open-with-page.png)
