// ListTile widget — the icon+label cell FolderView / ListView render for a file
// (spec §Widget catalog; Phase-2 plan Task 8).
//
// Composes the listTileRecipe (recipes/list-tile.ts — the grid/list layout
// axis) over a Box, with an Icon child for the glyph and a Label child for the
// name. `grid` stacks the icon above a centered, wrapping label (the desktop /
// Filer icon-view cell); `list` lays the icon left of a single-line ellipsized
// label (the Filer list-row name). The glyph sizes per layout (32px grid /
// 18px list) to match v1's `.cb-desktop-glyph` / `.cb-folder-view-list-glyph`.
//
// SELECTED state is the accent-tint wash from v1's
// `.cb-folder-view-tile.is-selected` (background: rgb(var(--c-accent) / 0.18) —
// wash ONLY; the dashed outline is the separate cb-desktop-icon component, not
// the folder/list cell, so it is NOT applied here). Expressed as emotion off the
// `selected` prop and surfaced as a [data-selected] hook, NOT the v1
// `.is-selected` class (v2 rule: selection is a data-attr, emotion paints; no
// classnames as selector hooks). No hover fill (v1 tiles have none).
//
// Pure data builder, no DOM (lives under js/lib/pc-ui/) — returns an inert
// ElementSpec composed only from primitives + the Icon/Label widgets.
import { Box } from "../primitives.ts";
import { Icon } from "./icon.tsx";
import { Label } from "./label.tsx";
import { listTileRecipe } from "../recipes/list-tile.ts";
import type { BoxProps } from "../primitives.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

export type ListTileLayout = "grid" | "list";

// Glyph box per layout — replicates v1 (.cb-desktop-glyph 32px grid /
// .cb-folder-view-list-glyph 18px list).
const ICON_SIZE: Record<ListTileLayout, number> = { grid: 32, list: 18 };

// SELECTED visual — the accent wash from v1's `.cb-folder-view-tile.is-selected`
// (background only). Carried under the [data-selected] branch (the sidebar.ts
// idiom) so the selected look keys off the SAME data attr we stamp — never the
// v1 `.is-selected` class. Always part of the style; the attr's presence toggles
// whether it matches. Token-only color.
const ITEM_SELECTED_STYLE: StyleObject = {
  "&[data-selected]": {
    background: "rgb(var(--c-accent) / 0.18)",
  },
};

// The name label's per-layout shape. grid wraps + centers (v1
// `.cb-folder-view-name`: max-width 76px, word-break, centered, line-height
// 1.1); list is a single ellipsized line that fills the row.
const LABEL_STYLE: Record<ListTileLayout, StyleObject> = {
  grid: {
    textAlign: "center",
    wordBreak: "break-word",
    maxWidth: "76px",
    lineHeight: "1.1",
  },
  list: {
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
};

export interface ListTileProps extends Pick<BoxProps,
  "onClick" | "onDoubleClick" | "onContextMenu" | "onPointerDown" | "controllerRef"> {
  // Glyph name (resolved by recipes/icon.ts). Optional — a label-only tile
  // renders without a glyph (some list rows are textual).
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
    ...(props.style ?? {}),
  };

  const iconNode = props.icon
    ? (<Icon name={props.icon} size={ICON_SIZE[layout]} />)
    : null;
  const labelNode = (
    <Label size="sm" style={LABEL_STYLE[layout]}>{props.label}</Label>
  );

  const children: WidgetTree = [
    ...(iconNode ? [iconNode] : []),
    labelNode,
    ...(props.children == null ? [] : [props.children]),
  ];

  const spec = (
    <Box
      role="option"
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

  // [data-selected] is the selection query hook (FolderView's marquee / keyboard
  // nav / tests find selected tiles by it) — NOT the v1 `.is-selected` class.
  // Box's spec builder only carries the BOX_ATTRS allowlist, so stamp it here.
  spec.attrs = {
    ...(spec.attrs ?? {}),
    "data-list-tile": "",
    ...(selected ? { "data-selected": "" } : {}),
  };
  return spec;
}
