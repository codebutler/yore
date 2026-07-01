# Atlas — catalog-generated layers menu

**Shows:** The layers menu generated from the LAYER_SOURCES catalog: a "Roads"
radio group (Built-in highways / Detailed / TIGER years — the mutually
exclusive road+city network sources; the land/water base is always shared
underneath, never switched away) and a checkable "Overlays" group (Detailed
terrain, US hydrography). "Base map" was renamed "Built-in highways" since the
choice is only the road network; radio/check indicators mark state, and a
right-aligned download glyph (menu.js trailingIcon) marks sources not yet
installed. A future country dataset is one catalog row.
**Area:** js/apps/atlas/ (data-source.js LAYER_SOURCES + generated menu)
**Used in:** PR #406 · commit (pending)
**Captured:** 2026-07-01

![Atlas layers menu with Roads and Overlays sections](./layers-menu.png)
