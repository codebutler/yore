# Atlas port — map layers/editions menu, functional verification

**Shows:** the toolbar's "Map layers" button opening the edition/overlay menu
(`openMenu`), generated from the `LAYER_SOURCES` catalog in `data-source.js` —
a "Roads" radio group (Built-in highways active) and an "Overlays" checkbox
group, each not-yet-installed disc showing its download glyph. Unchanged from
the classic app; verifies the port's `ToolButton` click still anchors the menu
correctly via the widget's `ClickInfo` bounds.
**Area:** js/apps/atlas/
**Used in:** PR #430 · epic #420 Wave 3 (atlas toolkit port)
**Captured:** 2026-07-09

![Atlas map layers menu, anchored under the toolbar button](./atlas-port-layers-menu.png)
