# Sharing settings on the sdk/gui toolkit

**Shows:** The Sharing control panel after its port to the DOM-free toolkit — master switch, computer-name field (focused with value selected, as on open), shared-folders list, web-site switch, script permissions. Byte-compared against the classic version with a pinned hostname, focused AND blurred: 0 differing pixels. Two dead classic CSS rules (hostname face + outline suppression, both out-specified by base.css) are mirrored as they actually painted.
**Area:** js/apps/settings-sharing/ (view.ts on sdk/gui), sdk/gui/toolkit.ts (Input.selectAll, focus-outline parity)
**Used in:** PR #391 · commit 270634e9
**Captured:** 2026-07-08

![Sharing settings window, toolkit port](./settings-sharing-toolkit.png)
