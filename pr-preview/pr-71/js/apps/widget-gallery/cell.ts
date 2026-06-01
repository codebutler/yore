// Gallery cell — a fixed-size box carrying the [data-widget="<id>"] hook the
// capture harness clips. The cell is EXACTLY the manifest `size` (w × h) so the
// v2 shot matches the v1 shot dimensionally → a clean pixel diff. The widget
// content fills the cell (no padding, no centering chrome that would shift
// pixels) — each entry owns its own internal layout so it lays out identically
// in v1 and v2.
//
// data-widget is stamped onto spec.attrs directly (the Box spec builder only
// carries the BOX_ATTRS allowlist), the same idiom Sidebar/Toolbar/Statusbar
// use to attach their own marker attrs. Pure data builder — no DOM.
import { Box } from "pc-ui";
import type { ElementSpec, WidgetTree, StyleObject } from "pc-ui";

export interface CellSize {
  w: number;
  h: number;
}

// One captured cell: a `size`-boxed container tagged data-widget="<id>".
export function Cell(id: string, size: CellSize, content: WidgetTree): ElementSpec {
  const style: StyleObject = {
    boxSizing: "border-box",
    width: `${size.w}px`,
    height: `${size.h}px`,
    // The cell is a positioning context for any absolutely-placed sample
    // (Popover, Autocomplete dropdown) and a flow box for the rest.
    position: "relative",
    overflow: "hidden",
    background: "var(--bg-window)",
  };
  const spec = Box({ style, children: content });
  spec.attrs = { ...spec.attrs, "data-widget": id };
  return spec;
}
