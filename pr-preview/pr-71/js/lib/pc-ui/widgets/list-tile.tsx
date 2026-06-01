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
// v1's `.px-icon` paints `background-color: currentColor` masked by the glyph
// SVG; the folder/list cell's resting tint is the wrapper's accent-0.85, so the
// glyph reads in accent — NOT the dim-fg label color. When the icon name is one
// v1's css/icons.css never defined (e.g. `px-file`, which has no `--icon`), the
// mask is unset and v1 renders the inner box as a SOLID accent square — that
// undefined-glyph fallback is the canonical file-tile render, reproduced here as
// the inner glyph's solid `currentColor` fill (no mask).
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
// ElementSpec composed only from primitives + the Label widget.
import { Box } from "../primitives.ts";
import { Label } from "./label.tsx";
import { listTileRecipe } from "../recipes/list-tile.ts";
import type { BoxProps } from "../primitives.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

export type ListTileLayout = "grid" | "list";

// Glyph wrapper box per layout — replicates v1: `.cb-glyph` (28×28 outer,
// --cb-glyph-icon 24px inner) for grid, `.cb-folder-view-list-glyph` (18×18) for
// list.
const GLYPH_BOX: Record<ListTileLayout, number> = { grid: 28, list: 18 };
const GLYPH_ICON: Record<ListTileLayout, number> = { grid: 24, list: 18 };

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

// Glyph child — v1's `.cb-glyph` wrapper (flex-centered, accent-0.85 tint) over
// the inner glyph. The inner element is a SOLID accent square: it reproduces
// v1's undefined-`px-icon` fallback (no `--icon` mask → `background-color:
// currentColor` fills the box), which is exactly what the file-tile sample
// renders. Sized per layout from GLYPH_BOX / GLYPH_ICON.
function glyph(layout: ListTileLayout): ElementSpec {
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
      <Box
        style={{
          width: `${icon}px`,
          height: `${icon}px`,
          flex: "0 0 auto",
          // v1 `.px-icon` paints currentColor; with no `--icon` mask the box
          // fills solid (the canonical file-tile glyph render).
          background: "currentColor",
        }}
      />
    </Box>
  ) as ElementSpec;
}

export interface ListTileProps extends Pick<BoxProps,
  "onClick" | "onDoubleClick" | "onContextMenu" | "onPointerDown" | "controllerRef"> {
  // Glyph name. Currently a presence flag — when set, the tile renders v1's
  // accent glyph box (the undefined-`px-icon` solid square the file-tile sample
  // shows). Optional — a label-only tile renders without a glyph (some list rows
  // are textual).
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

  const iconNode = props.icon ? glyph(layout) : null;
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
    ...spec.attrs,
    "data-list-tile": "",
    ...(selected ? { "data-selected": "" } : {}),
  };
  return spec;
}
