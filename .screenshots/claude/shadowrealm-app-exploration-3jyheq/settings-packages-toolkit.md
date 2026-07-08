# Add/Remove Programs on the sdk/gui toolkit

**Shows:** The Add/Remove Programs control panel after its port to the DOM-free toolkit — package rows with glyph, owner/size/status meta, Install/Update/Remove actions, statusbar. Byte-compared against the classic version: 0 differing pixels (the StatusBar component was corrected to the exact cb-statusbar recipe in the process).
**Area:** js/apps/settings-packages/ (view.ts on sdk/gui), sdk/gui/toolkit.ts (StatusBar)
**Used in:** PR #391 · commit f8298eeb
**Captured:** 2026-07-07

![Add/Remove Programs window, toolkit port](./settings-packages-toolkit.png)
