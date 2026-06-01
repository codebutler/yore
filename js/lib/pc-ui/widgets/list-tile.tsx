// ListTile widget — the icon+label cell FolderView / ListView render for a file
// (spec §Widget catalog; Phase-2 plan Task 8).
//
// Composes the listTileRecipe (recipes/list-tile.ts — the grid/list layout
// axis) over a Box, with a glyph child and a Label child for the name. `grid`
// stacks the glyph above a centered, wrapping label (the Filer icon-view cell);
// `list` lays the glyph left of a single-line ellipsized label (the Filer
// list-row name).
//
// GLYPH BOX — a faithful port of v1's `.cb-glyph` wrapper (css/base.css): a
// 28×28 flex-centered box tinted `rgb(var(--c-accent) / 0.85)` (its
// --cb-glyph-accent), holding a 24×24 inner glyph (`.cb-glyph > .px-icon`). The
// list layout uses v1's `.cb-folder-view-list-glyph` (18×18 box / 18px glyph).
// The inner glyph is the Icon widget (recipes/icon.ts mask resolver): v1's
// `.px-icon` paints `background-color: currentColor` masked by the glyph SVG, so
// `px-folder` reads as the outlined folder shape, tinted by the wrapper's
// accent-0.85 (NOT the dim-fg label color). When the icon name is one v1's
// css/icons.css never defined (e.g. `px-file`, which has no `--icon`),
// resolveIconUrl returns null → the Icon emits no mask and the box fills as a
// SOLID accent square — exactly v1's undefined-glyph file-tile render. Earlier
// the inner box was ALWAYS a solid square (it ignored the icon name), which
// flattened every folder tile to a square and inflated the list-view /
// virtual-grid diff; routing through Icon restores the real folder outline.
//
// SELECTED state is v1's `.cb-folder-view-tile.is-selected`
// (css/cb-folder-view.css): the accent-tint wash (background: rgb(var(--c-accent)
// / 0.18)) AND a 1px dashed accent marquee outline (outline: 1px dashed
// rgb(var(--c-accent) / 0.55)) around the cell. Earlier this carried the wash
// only — the outline was wrongly attributed to the separate cb-desktop-icon
// component, but the folder/list cell rule itself draws it, so the selected grid
// tile lost its marquee (the virtual-grid parity hole). The grid cell carries no
// `overflow: hidden`, and the outline draws at the border-box edge inside the
// surrounding 8px grid gap, so it renders unclipped. Expressed as emotion off the
// `selected` prop and surfaced as a [data-selected] hook, NOT the v1
// `.is-selected` class (v2 rule: selection is a data-attr, emotion paints; no
// classnames as selector hooks). No hover fill (v1 tiles have none).
//
// Pure data builder, no DOM (lives under js/lib/pc-ui/) — returns an inert
// ElementSpec composed only from primitives + the Label widget.
import { Box } from "../primitives.ts";
import { Label } from "./label.tsx";
import { Icon } from "./icon.tsx";
import { listTileRecipe } from "../recipes/list-tile.ts";
import type { BoxProps } from "../primitives.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

export type ListTileLayout = "grid" | "list";

// Glyph wrapper box per layout — replicates v1: `.cb-glyph` (28×28 outer,
// --cb-glyph-icon 24px inner) for grid, `.cb-folder-view-list-glyph` (18×18) for
// list.
const GLYPH_BOX: Record<ListTileLayout, number> = { grid: 28, list: 18 };
const GLYPH_ICON: Record<ListTileLayout, number> = { grid: 24, list: 18 };

// SELECTED visual — v1's `.cb-folder-view-tile.is-selected` (the accent wash AND
// the dashed marquee outline). Carried under the [data-selected] branch (the
// sidebar.ts idiom) so the selected look keys off the SAME data attr we stamp —
// never the v1 `.is-selected` class. Always part of the style; the attr's
// presence toggles whether it matches. The outline (not a border) draws outside
// the border box without reflowing the cell and sits in the grid gap, so it
// shows even though the scroller clips overflow. Token-only colors.
const ITEM_SELECTED_STYLE: StyleObject = {
  "&[data-selected]": {
    background: "rgb(var(--c-accent) / 0.18)",
    outline: "1px dashed rgb(var(--c-accent) / 0.55)",
  },
};

// The name label's per-layout shape. Both pin v1's tile text metrics, overriding
// the Label widget's own size/variant axes (merged last in Label, so these win):
//   - `fontSize: 13px` — v1's name span inherits `.cb-folder-view-tile`'s 13px,
//     NOT the Label `size="sm"` default (12px).
//   - `color: rgb(var(--c-fg) / 0.85)` — v1's tile fg alpha, vs the default Label
//     variant's 0.9.
// grid wraps + centers (v1 `.cb-folder-view-name`: max-width 76px, word-break,
// centered, line-height 1.1); list is a single ellipsized line that fills the row.
const LABEL_STYLE: Record<ListTileLayout, StyleObject> = {
  grid: {
    // v1's `.cb-folder-view-name` is a `<div>` (block); the Label widget renders
    // a `<span>` (inline). Inline vs block resolves the `line-height: 1.1` line
    // box's half-leading to a different sub-pixel baseline, which fringes the
    // glyph anti-aliasing in the pixel diff. Force `display: block` so the name's
    // baseline math matches v1's div exactly.
    display: "block",
    fontSize: "13px",
    color: "rgb(var(--c-fg) / 0.85)",
    textAlign: "center",
    wordBreak: "break-word",
    maxWidth: "76px",
    lineHeight: "1.1",
  },
  list: {
    fontSize: "13px",
    color: "rgb(var(--c-fg) / 0.85)",
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
};

// Glyph child — v1's `.cb-glyph` wrapper (flex-centered, accent-0.85 tint) over
// the inner glyph. The inner element is the Icon widget keyed on the entry's
// glyph name: a resolvable name (e.g. `px-folder`) paints the masked SVG outline
// in the inherited accent tint, while an unmasked name (`px-file`) resolves to no
// URL → Icon emits a SOLID accent square (v1's undefined-`px-icon` fallback, the
// canonical file-tile render). currentColor flows from the wrapper, so both read
// in accent. Sized per layout from GLYPH_BOX / GLYPH_ICON.
function glyph(layout: ListTileLayout, name: string): ElementSpec {
  const box = GLYPH_BOX[layout];
  const icon = GLYPH_ICON[layout];
  return (
    <Box
      style={{
        width: `${box}px`,
        height: `${box}px`,
        flex: "0 0 auto",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        // v1 `.cb-glyph` color: rgb(var(--c-accent) / var(--cb-glyph-accent)),
        // with --cb-glyph-accent: 0.85.
        color: "rgb(var(--c-accent) / 0.85)",
      }}
    >
      <Icon name={name} size={icon} style={{ verticalAlign: "0" }} />
    </Box>
  ) as ElementSpec;
}

export interface ListTileProps extends Pick<BoxProps,
  "onClick" | "onDoubleClick" | "onContextMenu" | "onPointerDown" | "controllerRef"> {
  // Glyph name, resolved by recipes/icon.ts (e.g. "px-folder", "px-file"). Drives
  // the masked Icon inside the accent glyph box: resolvable names paint the SVG
  // outline, unmasked names (`px-file`) fall back to the solid accent square.
  // Optional — a label-only tile renders without a glyph (some list rows are
  // textual).
  icon?: string;
  label: string;
  selected?: boolean;
  // Orientation: "grid" (vertical, default) or "list" (horizontal).
  layout?: ListTileLayout;
  style?: StyleObject;
  class?: string;
  // Extra trailing content (e.g. a size/date column in list view).
  children?: WidgetTree;
}

export function ListTile(props: ListTileProps): ElementSpec {
  const layout: ListTileLayout = props.layout ?? "grid";
  const selected = props.selected === true;

  const style: StyleObject = {
    ...listTileRecipe({ variant: layout }),
    ...ITEM_SELECTED_STYLE,
    ...props.style,
  };

  const iconNode = props.icon ? glyph(layout, props.icon) : null;
  const labelNode = (
    <Label size="sm" style={LABEL_STYLE[layout]}>{props.label}</Label>
  );

  const children: WidgetTree = [
    ...(iconNode ? [iconNode] : []),
    labelNode,
    ...(props.children == null ? [] : [props.children]),
  ];

  // [data-list-tile] marks the tile; [data-selected] is the selection query hook
  // (FolderView's marquee / keyboard nav / tests find selected tiles by it) — NOT
  // the v1 `.is-selected` class. Both are set directly on the JSX (the
  // dataAriaAttrs rest-key path forwards them into attrs); a conditional
  // `data-selected={… : undefined}` omits the attr entirely when unselected.
  return (
    <Box
      role="option"
      data-list-tile=""
      data-selected={selected ? "" : undefined}
      style={style}
      class={props.class}
      onClick={props.onClick}
      onDoubleClick={props.onDoubleClick}
      onContextMenu={props.onContextMenu}
      onPointerDown={props.onPointerDown}
      controllerRef={props.controllerRef}
    >
      {children}
    </Box>
  ) as ElementSpec;
}
