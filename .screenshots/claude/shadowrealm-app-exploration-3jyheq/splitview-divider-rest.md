# SplitView divider — rest state (styleRule re-back)

**Shows:** Help's sidebar SplitView divider at rest after the hover/press states moved from JS-composed inline refinements onto a real `styleRule`-backed CSS class — rest border unchanged (`1px solid rgba(40,60,120,.18)`, byte-identical computed style vs pre-change).
**Area:** sdk/gui/toolkit.ts (SplitView) · sdk/gui/style-rule.ts
**Used in:** shell epic PR 1.0a · commit 9118b69b (paired hover shot: `splitview-divider-hover.png`)
**Captured:** 2026-07-12

![SplitView divider at rest](./splitview-divider-rest.png)
