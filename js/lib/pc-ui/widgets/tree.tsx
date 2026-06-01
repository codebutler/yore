// Tree widget — generic data-driven hierarchical view with expand/collapse +
// selection (spec §UI custom-elements Tree; Phase-2 plan Task 7). The v2 inert-
// spec port of v1's <cb-tree> (js/components/cb-tree.js + css/cb-tree.css).
//
//   Tree({
//     nodes: [
//       { id: "a", label: "A", count: 3, children: [
//         { id: "a/x", label: "X" },
//       ]},
//       { id: "b", label: "B" },        // leaf (no `children` array)
//     ],
//     expanded: new Set(["a"]),
//     value: "a/x",
//     onSelect: ({ id, node, kind }) => { … },   // kind: "branch" | "leaf"
//     onToggle: ({ id, node, expanded }) => { … },
//   })
//
// BEHAVIOR (matches v1 cb-tree.js / Finder conventions):
//   - RECURSIVE render: a flat sequence of rows, each indented by its depth
//     (v1's `--cb-tree-depth` → emotion paddingLeft here). A branch's children
//     render ONLY when `expanded` carries the branch id.
//   - A branch row shows a twist control (chevron-right collapsed / chevron-down
//     expanded) + label + optional count; a leaf shows a width-matched spacer +
//     label + optional count (so labels align across branches/leaves at a depth).
//   - Clicking a branch's TWIST toggles expand/collapse →
//     onToggle({ id, node, expanded: !wasExpanded }) — and does NOT select.
//   - Clicking a branch's LABEL/row selects it AND auto-expands →
//     onSelect({ id, node, kind: "branch" }) (we pass the next-expanded flag in
//     the row builder so the host can keep `expanded` in sync, exactly as v1's
//     click handler emits tree-select then auto-toggles a collapsed branch).
//   - Clicking a leaf row selects it → onSelect({ id, node, kind: "leaf" }).
//   - The node whose id === `value` is ACTIVE: it carries the [data-selected]
//     hook + the accent-tint emotion branch (NOT v1's .is-selected class — the
//     v2 selection-state-as-data-attr rule).
//
// EMOTION-ONLY, data-* HOOKS (v2 CSS model — no .cb-*/px-*/tag classes):
//   - Tree root → [data-tree], role="tree".
//   - each row  → [data-tree-node] + [data-node-id]; ACTIVE row → [data-selected].
//   - twist     → the Icon widget (chevron SVG mask), NOT a px-icon class.
//
// Token-only colors (rgb(var(--c-*) / α)); cursor via var(--cursor-pointer).
// A single flat row style + state nested-selectors — no variant axis, so NO
// recipe (per the conventions: a recipe is only for a multi-variant matrix).
//
// Pure data builder, no DOM (lives under js/lib/pc-ui/) — returns an inert
// ElementSpec composed only from primitives (Box/Text) + the Icon/Label widgets.
// Authored in JSX: <Box>/<Icon>/<Label> (capitalized) route through the SAME
// component fns the prior direct calls used (jsx(Box, props) → Box(props)), so
// the emitted inert spec is byte-for-byte identical. All host-realm logic (the
// onClick/onToggle handlers, the recursive buildRows walk, the post-build
// attr-stamping for [data-tree]/[data-tree-node]/[data-selected]) is unchanged —
// only the returned spec tree becomes JSX.
import { Box } from "../primitives.ts";
import { Icon } from "./icon.tsx";
import { Label } from "./label.tsx";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

// ── Marker attributes — tests + future host queries key off these. ───────────
const ROOT_ATTR = "data-tree";
const NODE_ATTR = "data-tree-node";

// One tree node. `children` present (an array) ⇒ branch; absent ⇒ leaf. Matches
// v1's node shape (id/label/count/children).
export interface TreeNode {
  id: string;
  label: string;
  count?: number;
  children?: TreeNode[];
  // Optional glyph drawn before the label (v1 cb-tree's node `icon`, e.g.
  // "px-folder" / "px-computer"). 16px, matching v1's `.cb-tree-icon`.
  icon?: string;
}

export interface TreeSelectDetail {
  id: string;
  node: TreeNode;
  kind: "branch" | "leaf";
}

export interface TreeToggleDetail {
  id: string;
  node: TreeNode;
  expanded: boolean;
}

export interface TreeProps {
  nodes: TreeNode[];
  // ids of expanded branches (a branch's children render only when its id is
  // here). Omit ⇒ everything collapsed.
  expanded?: Set<string>;
  // id of the selected/active node.
  value?: string;
  onSelect?: (detail: TreeSelectDetail) => void;
  onToggle?: (detail: TreeToggleDetail) => void;
  style?: StyleObject;
}

// Root container — v1's `:host` block (block flow, VT323, user-select none).
// The host is a scroll surface (apps size it); rows live as flat flow children.
const ROOT_STYLE: StyleObject = {
  display: "block",
  overflow: "auto",
  fontFamily: '"VT323", monospace',
  fontSize: "14px",
  userSelect: "none",
};

// Depth indent step — v1's `--cb-tree-indent` (12px) added per depth level on
// top of the row's base 4px left padding.
const INDENT_STEP = 12;
const BASE_PAD_LEFT = 4;

// Per-row base style — v1's `.cb-tree-row` (flex, 1px/4px padding, 4px gap,
// pointer cursor, no-wrap) + hover wash + the [data-selected] accent tint
// (v2 data-attr selection, NOT v1's `.is-selected` class). v1 HAS a row hover
// and a pointer cursor, so they are replicated faithfully (not invented).
function rowStyle(depth: number): StyleObject {
  return {
    display: "flex",
    alignItems: "center",
    gap: "4px",
    padding: "1px 4px",
    paddingLeft: `${BASE_PAD_LEFT + depth * INDENT_STEP}px`,
    cursor: "var(--cursor-pointer)",
    whiteSpace: "nowrap",
    "&:hover": { background: "rgb(var(--c-accent) / 0.08)" },
    // Active row — accent tint, keyed off the SAME [data-selected] attr we stamp
    // (the sidebar/list-tile idiom). v1's `.cb-tree-row.is-selected`.
    "&[data-selected]": { background: "rgb(var(--c-accent) / 0.22)" },
  };
}

// Twist control — v1's `.cb-tree-twist` (14px box, 0.7 opacity, 1 on hover).
const TWIST_STYLE: StyleObject = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  flex: "0 0 14px",
  width: "14px",
  height: "14px",
  opacity: 0.7,
  cursor: "var(--cursor-pointer)",
  "&:hover": { opacity: 1 },
};

// Node glyph — v1's `.cb-tree-icon` (16px box, no shrink).
const ICON_STYLE: StyleObject = { flex: "0 0 16px", width: "16px", height: "16px" };

// Leaf spacer — reserves the twist's width so leaf labels align with branch
// labels at the same depth (v1's `.cb-tree-leaf-spacer`).
const SPACER_STYLE: StyleObject = {
  display: "inline-block",
  flex: "0 0 14px",
  width: "14px",
  height: "14px",
};

// Label cell — v1's `.cb-tree-label` (fills, ellipsizes). Branch labels are
// emphasized (v1's `--cb-tree-branch-weight`, default 600).
function labelStyle(isBranch: boolean): StyleObject {
  return {
    flex: "1 1 auto",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    // v1's `.cb-tree-label` is a bare <span> that inherits `line-height: normal`
    // from `:host` (neither rule sets line-height). The `Label` widget's `size`
    // axis would otherwise force `line-height: 1.4`, inflating the row height
    // past v1's ~18px. Pin it back to `normal` so rows match v1 pixel-for-pixel.
    lineHeight: "normal",
    // v1's `--cb-tree-branch-weight` (default 600); a host can flatten the
    // branch emphasis by setting the var on the Tree root (Filer sets `normal`).
    ...(isBranch ? { fontWeight: "var(--cb-tree-branch-weight, 600)" } : {}),
  };
}

// Count badge — v1's `.cb-tree-count` (dim, 12px, tabular, no shrink).
const COUNT_STYLE: StyleObject = {
  opacity: 0.55,
  fontSize: "12px",
  marginLeft: "2px",
  fontVariantNumeric: "tabular-nums",
  flex: "0 0 auto",
};

function isBranchNode(node: TreeNode): boolean {
  return Array.isArray(node.children);
}

// Build one row spec for `node` at `depth`. A branch gets a twist whose click
// toggles (and does NOT bubble into select); the rest of the row selects.
function buildRow(node: TreeNode, depth: number, props: TreeProps): ElementSpec {
  const isBranch = isBranchNode(node);
  const expandedSet = props.expanded;
  const isExpanded = isBranch && expandedSet != null && expandedSet.has(node.id);
  const isSelected = props.value != null && props.value === node.id;

  const onSelect = props.onSelect;
  const onToggle = props.onToggle;

  // Twist (branch) / spacer (leaf). The twist owns its own onClick → toggle;
  // because it's a distinct child element, the renderer wires its click handler
  // separately from the row's, replacing v1's `e.target.dataset.role === 'twist'`
  // hit-test (which the inert-spec model can't do — there's no live target).
  const lead: ElementSpec = isBranch ? (
    <Box
      role="button"
      tabIndex={-1}
      style={TWIST_STYLE}
      // stopPropagation so a twist click ONLY toggles — it must not bubble to
      // the row's select handler (v1 hit-tested `dataset.role === 'twist'`).
      onClick={
        onToggle
          ? (e?: MouseEvent) => {
              e?.stopPropagation();
              onToggle({ id: node.id, node, expanded: !isExpanded });
            }
          : undefined
      }
    >
      <Icon name={isExpanded ? "chevron-down" : "chevron-right"} size={14} />
    </Box>
  ) : (
    <Box style={SPACER_STYLE} />
  );

  // Optional node glyph between the twist/spacer and the label (v1's
  // `.cb-tree-icon`, 16px). Folder/computer glyphs in Filer's tree, etc.
  const iconNode: ElementSpec | null = node.icon ? <Icon name={node.icon} size={16} style={ICON_STYLE} /> : null;

  const labelNode = (
    <Label size="md" style={labelStyle(isBranch)}>
      {node.label ?? ""}
    </Label>
  );

  const countNode: ElementSpec | null =
    node.count != null ? <Box style={COUNT_STYLE}>{`(${node.count})`}</Box> : null;

  const children: WidgetTree = [lead, ...(iconNode ? [iconNode] : []), labelNode, ...(countNode ? [countNode] : [])];

  // Row click → select. v1 auto-expands a collapsed branch when its label/row is
  // clicked ("show me what's in here"); we surface the post-select expand by
  // passing the same kind to onSelect — the host keeps `expanded` in sync (the
  // declarative analog of v1's internal re-render + auto-toggle). A branch row
  // click selects only (the twist is the explicit toggle affordance), but to
  // match v1's auto-expand, a NOT-yet-expanded branch also fires onToggle so the
  // host opens it on the first label click.
  const rowClick = onSelect || onToggle
    ? () => {
        if (onSelect) {
          onSelect({ id: node.id, node, kind: isBranch ? "branch" : "leaf" });
        }
        // Auto-expand a collapsed branch on label/row click (v1 parity).
        if (isBranch && !isExpanded && onToggle) {
          onToggle({ id: node.id, node, expanded: true });
        }
      }
    : undefined;

  const row = (
    <Box role="treeitem" tabIndex={0} style={rowStyle(depth)} onClick={rowClick}>
      {children}
    </Box>
  ) as ElementSpec;

  const attrs: Record<string, unknown> = {
    ...(row.attrs ?? {}),
    [NODE_ATTR]: "",
    "data-node-id": String(node.id),
  };
  if (isBranch) attrs["aria-expanded"] = isExpanded ? "true" : "false";
  // Selection is a data-attr, NOT v1's .is-selected class.
  if (isSelected) attrs["data-selected"] = "";
  row.attrs = attrs;
  return row;
}

// Recursively flatten the node tree into rows, rendering a branch's children
// only when it's expanded (v1's `_renderNodes`).
function buildRows(nodes: TreeNode[], depth: number, props: TreeProps, out: ElementSpec[]): void {
  const expandedSet = props.expanded;
  for (const node of nodes) {
    out.push(buildRow(node, depth, props));
    if (isBranchNode(node) && expandedSet != null && expandedSet.has(node.id)) {
      buildRows(node.children as TreeNode[], depth + 1, props, out);
    }
  }
}

export function Tree(props: TreeProps): ElementSpec {
  const rows: ElementSpec[] = [];
  buildRows(props.nodes ?? [], 0, props, rows);

  const style: StyleObject = { ...ROOT_STYLE, ...(props.style ?? {}) };
  const spec = (
    <Box role="tree" tabIndex={0} style={style}>
      {rows}
    </Box>
  ) as ElementSpec;
  // [data-tree] is the query hook (host / tests find the tree); Box's spec
  // builder only carries the BOX_ATTRS allowlist, so stamp it here.
  spec.attrs = { ...(spec.attrs ?? {}), [ROOT_ATTR]: "" };
  return spec;
}
