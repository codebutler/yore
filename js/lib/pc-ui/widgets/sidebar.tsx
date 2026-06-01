// Sidebar / SidebarSection / SidebarItem — the left-rail category nav (spec
// §UI custom-elements cb-sidebar; Phase 2 Task 5). Absorbs v1's
// <cb-sidebar> / <cb-sidebar-section> / <cb-sidebar-item> trio + css/
// cb-sidebar.css into a Box-based family of pure data builders.
//
// Used for left-side category / folder / peer / room navigation (Glyphs
// icon-set rail today; Calendar categories, Mail folders, Filer places,
// Buddies rosters in later refactors).
//
//   Sidebar({ variant, density },
//     SidebarSection({ header: "Pixelarticons" },
//       SidebarItem({ value: "px", active: true, onSelect }, "v2"),
//       SidebarItem({ value: "px-v1", onSelect }, "v1"),
//     ),
//   )
//
// EMOTION-ONLY, data-* HOOKS (v2 CSS model — no .cb-*/tag classes):
//   - Sidebar root  → [data-sidebar] + sidebarRecipe (variant/density matrix).
//   - SidebarSection→ [data-sidebar-section] (+ [data-header] for the heading,
//     rendered via a `::before { content: attr(data-header) }` emotion rule —
//     same trick v1 used, attr-driven so the label stays a real DOM attribute).
//   - SidebarItem   → [data-sidebar-item]; ACTIVE state is [data-selected]
//     (NOT v1's .is-selected class — the v2 selection-state-as-data-attr rule),
//     with the accent-tint selected style + an &:hover accent tint, both inline
//     emotion. onSelect fires onClick with the item's value.
//
// Token-only colors (rgb(var(--c-*) / α)); cursor via var(--cursor-pointer).
// Pure data builders, no DOM (lives under js/lib/pc-ui/). Authored in JSX: the
// <Box> intrinsic-component path calls the SAME Box(props) builder, so the
// emitted inert spec is identical to the prior direct calls — the post-build
// attr stamping (data-sidebar / data-sidebar-section / data-sidebar-item +
// data-header / data-value / data-selected) stays verbatim, since Box only
// carries BOX_ATTRS.
import { Box } from "../primitives.ts";
import { sidebarRecipe } from "../recipes/sidebar.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

// ── Marker attributes — the recipe's descendant selectors key off these, so
// they must stay in sync with recipes/sidebar.ts. ──────────────────────────
const ROOT_ATTR = "data-sidebar";
const SECTION_ATTR = "data-sidebar-section";
const ITEM_ATTR = "data-sidebar-item";

export type SidebarVariant = "default" | "compact";
export type SidebarDensity = "default" | "tight";

export interface SidebarProps {
  // compact hides section headers (the recipe's variant axis).
  variant?: SidebarVariant;
  // tight trims item vertical padding (the recipe's density/size axis).
  density?: SidebarDensity;
  style?: StyleObject;
  children?: WidgetTree;
}

export function Sidebar(props: SidebarProps = {}): ElementSpec {
  const style: StyleObject = {
    ...sidebarRecipe({ variant: props.variant ?? "default", size: props.density ?? "default" }),
    ...(props.style ?? {}),
  };
  const spec = (
    <Box role="navigation" style={style}>
      {props.children}
    </Box>
  ) as ElementSpec;
  // [data-sidebar] is the query/selection hook the recipe's descendant rules
  // reach through; Box's spec builder only carries BOX_ATTRS, so stamp it here.
  spec.attrs = { ...(spec.attrs ?? {}), [ROOT_ATTR]: "" };
  return spec;
}

export interface SidebarSectionProps {
  // Uppercased heading rendered above the section's items (omit for a
  // label-less group, e.g. a top-of-list "All" entry).
  header?: string;
  style?: StyleObject;
  children?: WidgetTree;
}

// The section heading is a `::before` pseudo whose text comes from the
// data-header attr — matches v1's `content: attr(header)` so the label stays a
// plain DOM attribute (and the recipe's compact-variant rule can hide it).
const SECTION_STYLE: StyleObject = {
  display: "flex",
  flexDirection: "column",
  "&[data-header]::before": {
    content: "attr(data-header)",
    fontSize: "11px",
    textTransform: "uppercase",
    letterSpacing: "0.06em",
    color: "rgb(var(--c-fg) / 0.55)",
    padding: "8px 12px 2px",
  },
};

export function SidebarSection(props: SidebarSectionProps = {}): ElementSpec {
  const style: StyleObject = { ...SECTION_STYLE, ...(props.style ?? {}) };
  const spec = (
    <Box role="group" style={style}>
      {props.children}
    </Box>
  ) as ElementSpec;
  const attrs: Record<string, unknown> = { ...(spec.attrs ?? {}), [SECTION_ATTR]: "" };
  if (props.header != null) attrs["data-header"] = String(props.header);
  spec.attrs = attrs;
  return spec;
}

export interface SidebarItemProps {
  value: string;
  active?: boolean;
  onSelect?: (value: string) => void;
  style?: StyleObject;
  children?: WidgetTree;
}

// Base row + hover/focus tints (inline emotion; v1's :host(cb-sidebar-item)).
const ITEM_STYLE: StyleObject = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "8px",
  padding: "3px 12px",
  cursor: "var(--cursor-pointer)",
  color: "rgb(var(--c-fg) / 0.85)",
  fontSize: "13px",
  outline: "none",
  "&:hover": { background: "rgb(var(--c-accent) / 0.08)" },
  "&:focus-visible": {
    outline: "1px dotted rgb(var(--c-accent) / 0.85)",
    outlineOffset: "-3px",
  },
};

// Active row — accent tint. Carried under the [data-selected] branch so the
// selected look keys off the SAME data attr we stamp (no .is-selected class).
const ITEM_SELECTED_STYLE: StyleObject = {
  "&[data-selected]": {
    background: "rgb(var(--c-accent) / 0.22)",
    color: "rgb(var(--c-fg))",
    fontWeight: 600,
  },
};

export function SidebarItem(props: SidebarItemProps): ElementSpec {
  const active = props.active === true;
  const style: StyleObject = {
    ...ITEM_STYLE,
    ...ITEM_SELECTED_STYLE,
    ...(props.style ?? {}),
  };
  const onSelect = props.onSelect;
  const spec = (
    <Box
      role="button"
      tabIndex={0}
      style={style}
      onClick={onSelect ? () => onSelect(props.value) : undefined}
    >
      {props.children}
    </Box>
  ) as ElementSpec;
  const attrs: Record<string, unknown> = {
    ...(spec.attrs ?? {}),
    [ITEM_ATTR]: "",
    "data-value": String(props.value),
  };
  // Selection is a data-attr, NOT v1's .is-selected class.
  if (active) attrs["data-selected"] = "";
  spec.attrs = attrs;
  return spec;
}
