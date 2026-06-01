// Gallery cell — a fixed-size box carrying the [data-widget="<id>"] hook the
// capture harness clips. The cell is EXACTLY the manifest `size` (w × h) so the
// v2 shot matches the v1 shot dimensionally → a clean pixel diff.
//
// PLACEMENT MUST MIRROR THE V1 GALLERY'S `.wstage` EXACTLY (scripts/visual/
// widgets/v1-gallery/index.html): the v1 reference centers every widget inside
// the cell (`display:flex; align-items:center; justify-content:center`) with
// `padding:6px`. A natural-sized widget (Label, Icon, Input, Statusbar text…)
// that does NOT fill its cell therefore lands at the cell CENTER in v1 — so the
// v2 cell must center it the same way, or it sits top-left and the whole widget
// reads as a diagonal pixel-shift in the diff (a HARNESS-fairness artifact, not a
// real widget defect). Widgets that fill the cell (height:100% entries) self-
// position and the centering is a no-op for them — identical to v1.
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
    // Mirror v1's `.wstage`: center the widget with 6px padding so a natural-
    // sized sample lands at the same place as the v1 reference. Also the
    // positioning context for any absolutely-placed sample (Popover,
    // Autocomplete dropdown).
    position: "relative",
    overflow: "hidden",
    background: "var(--bg-window)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "6px",
  };
  const spec = Box({ style, children: content });
  spec.attrs = { ...spec.attrs, "data-widget": id };
  return spec;
}
