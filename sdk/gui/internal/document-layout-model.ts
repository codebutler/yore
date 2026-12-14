// DocumentLayout's arrangement, as a pure value.
//
// A document layout is a tree of splits over tab GROUPS: each group holds an
// ordered list of tab ids and its active tab, and one group has the focus —
// the group a new tab joins and the one whose active tab the app sees as "the
// tab in front". Every operation is `(value, …) => value`, ends in
// `normalize`, and keeps the identity of every subtree it did not touch, so
// the widget can reuse its retained frames and split shells.
//
// Group ids (`g1`, `g2`, …) are minted here and are stable: focus, menus and
// commands name a group across edits. A new group takes one more than the
// highest id in the tree.
//
// Sizes. Every split is a weight split (split-tree.ts's policy with nothing
// flexing): a document grid has no fixed well the way a dock has its center.
//
// Region hit-testing (`regionAt`) and drop previews (`previewRect`) are pure
// functions of measured rects, so the drag's geometry is tested headless.
//
// No widget, renderer, or storage import belongs here: this module loads
// headless under `bun test`.

import { requiredValue } from "./invariant.ts";
import {
  findPath,
  insertBeside,
  isSplit,
  nodeAt,
  normalizeSplit,
  replaceAt,
  resizeAt as splitResizeAt,
  sameArray,
  type SplitAxis,
  type SplitPath,
  type SplitSide,
  type SplitSizePolicy,
} from "./split-tree.ts";
import { itemAt, requiredItem } from "../../std/array.ts";

/** One group of document tabs: a strip and the pane of its shown tab. */
export interface DocGroup {
  /** What the node is. */
  readonly kind: "group";
  /** The group's id, stable while it exists. */
  readonly id: string;
  /** Its tab ids, in strip order. */
  readonly tabs: readonly string[];
  /** The shown tab (null only for the lone empty group). */
  readonly active: string | null;
}

/** Groups side by side (`x`) or stacked (`y`), each with its weight. Named
 *  here, rather than as `SplitNode<DocGroup>`, because it is part of the
 *  arrangement value a Wren program reads (`gui/tools`); it is the same
 *  shape. */
export interface DocSplit {
  /** What the node is. */
  readonly kind: "split";
  /** `x` side by side, `y` stacked. */
  readonly axis: SplitAxis;
  /** The nodes it lays out. */
  readonly children: readonly DocTree[];
  /** One weight per child. */
  readonly sizes: readonly number[];
}
/** One node of a document arrangement: a split or a group. */
export type DocTree = DocSplit | DocGroup;

/** Where every tab sits: a tree of groups, and the group with the focus. */
export interface DocumentLayoutValue {
  /** The value's format: 1. */
  readonly version: number;
  /** The groups, split side by side or stacked. */
  readonly root: DocTree;
  /** The group new tabs land in and the commands act on. */
  readonly focusedGroup: string;
}

/** An edge of a group: where a split puts the new one. */
export type DocSide = SplitSide;
/** A neighbour, by direction. */
export type DocDirection = "left" | "right" | "up" | "down";

export type DocDropTarget =
  | { readonly kind: "strip"; readonly group: string; readonly index: number }
  | { readonly kind: "join"; readonly group: string }
  | { readonly kind: "split"; readonly group: string; readonly side: DocSide };

export interface DocRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** Where each group's tab strip sits: along the top (horizontal) or left (vertical). */
export type DocumentTabPosition = "top" | "left";

/** One group's measured geometry, in client pixels. */
export interface DocGroupRects {
  readonly group: string;
  readonly strip: DocRect;
  readonly pane: DocRect;
  readonly tabs: readonly { readonly id: string; readonly rect: DocRect }[];
  /** Strip orientation: `"x"` (horizontal, default) or `"y"` (vertical). */
  readonly stripAxis?: "x" | "y";
}

/** Nothing flexes: every split is a weight split. */
export const DOC_SIZE_POLICY: SplitSizePolicy<DocGroup> = {
  flexes: () => false,
  minPx: 80,
  minWeight: 0.05,
};

/** The share of a pane, from each edge, that splits rather than joins. */
export const DOC_SPLIT_BAND = 0.3;

// ── Construction + queries ──────────────────────────────────────────────────

export function documentLayout(tabs: readonly string[] = []): DocumentLayoutValue {
  return normalize({
    version: 1,
    root: { kind: "group", id: "g1", tabs: [...tabs], active: tabs[0] ?? null },
    focusedGroup: "g1",
  });
}

/** Every group, depth-first. */
export function groupsIn(root: DocTree): DocGroup[] {
  return isSplit(root) ? root.children.flatMap(groupsIn) : [root];
}

/** Every tab id, depth-first. */
export function tabsIn(value: DocumentLayoutValue): string[] {
  return groupsIn(value.root).flatMap((group) => group.tabs);
}

export function groupOf(value: DocumentLayoutValue, tab: string): DocGroup | null {
  return groupsIn(value.root).find((group) => group.tabs.includes(tab)) ?? null;
}

export function findGroup(value: DocumentLayoutValue, id: string): DocGroup | null {
  return groupsIn(value.root).find((group) => group.id === id) ?? null;
}

export function focusedGroup(value: DocumentLayoutValue): DocGroup {
  return findGroup(value, value.focusedGroup) ?? requiredItem(groupsIn(value.root), 0);
}

function pathOfGroup(root: DocTree, id: string): SplitPath | null {
  return findPath<DocGroup>(root, (node) => !isSplit(node) && node.id === id);
}

function mintGroupId(root: DocTree): string {
  let max = 0;
  for (const group of groupsIn(root)) {
    const match = /^g(\d+)$/.exec(group.id);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `g${String(max + 1)}`;
}

// ── Normalize ───────────────────────────────────────────────────────────────

function normalizeTree(node: DocTree, seen: Set<string>): DocTree | null {
  if (isSplit(node)) {
    return normalizeSplit<DocGroup>(
      node,
      node.children.map((child) => normalizeTree(child, seen)),
      DOC_SIZE_POLICY,
    );
  }
  const group = node;
  const tabs = group.tabs.filter((tab) => {
    if (typeof tab !== "string" || !tab || seen.has(tab)) return false;
    seen.add(tab);
    return true;
  });
  if (!tabs.length) return null;
  const active =
    group.active !== null && tabs.includes(group.active) ? group.active : requiredItem(tabs, 0);
  if (active === group.active && sameArray(tabs, group.tabs)) return group;
  return { kind: "group", id: group.id, tabs, active };
}

/** Enforce the invariants: each tab at most once, an active tab in every
 *  group, no empty group (but a lone empty root), no single-child or
 *  same-axis nested split, a focused group in the tree. Returns the same
 *  value object when it already holds. */
export function normalize(value: DocumentLayoutValue): DocumentLayoutValue {
  let root = normalizeTree(value.root, new Set());
  if (!root) {
    const ids = groupsIn(value.root).map((group) => group.id);
    const id = ids.includes(value.focusedGroup) ? value.focusedGroup : (ids[0] ?? "g1");
    const current = value.root;
    root =
      !isSplit(current) && current.id === id && !current.tabs.length && current.active === null
        ? current
        : { kind: "group", id, tabs: [], active: null };
  }
  const groups = groupsIn(root);
  const focused = groups.some((group) => group.id === value.focusedGroup)
    ? value.focusedGroup
    : requiredItem(groups, 0).id;
  if (root === value.root && focused === value.focusedGroup) return value;
  return { version: 1, root, focusedGroup: focused };
}

// ── Operations ──────────────────────────────────────────────────────────────

/** Drop tabs the app no longer lists; append new ones, in list order, to the
 *  focused group, the last one added becoming active. */
export function reconcile(
  value: DocumentLayoutValue,
  tabs: readonly string[],
): DocumentLayoutValue {
  const wanted = new Set(tabs);
  let next = value;
  for (const tab of tabsIn(value)) if (!wanted.has(tab)) next = removeTab(next, tab);
  const present = new Set(tabsIn(next));
  const added = tabs.filter((tab, index) => !present.has(tab) && tabs.indexOf(tab) === index);
  if (!added.length) return next;
  const group = focusedGroup(next);
  const path = requiredValue(
    pathOfGroup(next.root, group.id),
    "document-layout-model.ts: expected pathOfGroup(next.root, group.id)",
  );
  const root = replaceAt<DocGroup>(next.root, path, {
    ...group,
    tabs: [...group.tabs, ...added],
    active: requiredItem(added, added.length - 1),
  });
  return normalize({ ...next, root: root ?? next.root, focusedGroup: group.id });
}

export function activateTab(value: DocumentLayoutValue, tab: string): DocumentLayoutValue {
  const group = groupOf(value, tab);
  if (!group) return value;
  if (group.active === tab && value.focusedGroup === group.id) return value;
  const root =
    group.active === tab
      ? value.root
      : (replaceAt<DocGroup>(
          value.root,
          requiredValue(
            pathOfGroup(value.root, group.id),
            "document-layout-model.ts: expected pathOfGroup(value.root, group.id)",
          ),
          {
            ...group,
            active: tab,
          },
        ) ?? value.root);
  return { ...value, root, focusedGroup: group.id };
}

export function focusGroup(value: DocumentLayoutValue, group: string): DocumentLayoutValue {
  if (value.focusedGroup === group || !findGroup(value, group)) return value;
  return { ...value, focusedGroup: group };
}

/** The tab leaves the layout (closed, or moved to another window). Its group's
 *  active tab passes to its right-hand neighbour (else its left); an emptied
 *  group goes, and if it had the focus, the focus goes to its neighbour. */
export function removeTab(value: DocumentLayoutValue, tab: string): DocumentLayoutValue {
  const group = groupOf(value, tab);
  if (!group) return value;
  const path = requiredValue(
    pathOfGroup(value.root, group.id),
    "document-layout-model.ts: expected pathOfGroup(value.root, group.id)",
  );
  const index = group.tabs.indexOf(tab);
  const tabs = group.tabs.filter((id) => id !== tab);
  if (tabs.length) {
    const active =
      group.active === tab
        ? requiredItem(tabs, index < tabs.length ? index : index - 1)
        : group.active;
    const root = replaceAt<DocGroup>(value.root, path, { ...group, tabs, active }) ?? value.root;
    return normalize({ ...value, root });
  }
  if (!path.length) return normalize({ ...value, root: { ...group, tabs: [], active: null } });
  let focus = value.focusedGroup;
  if (focus === group.id) {
    const near = (["left", "up", "right", "down"] as const)
      .map((direction) => neighbourGroup(value, group.id, direction))
      .find((candidate) => candidate !== null);
    if (near) focus = near.id;
  }
  // The emptied group's share goes to its adjacent sibling (the earlier one,
  // else the next), so the rest of the row keeps its proportions.
  const parentPath = path.slice(0, -1);
  const parent = nodeAt<DocGroup>(value.root, parentPath);
  let withSizes = value.root;
  if (parent && isSplit(parent)) {
    const index = requiredItem(path, path.length - 1);
    const neighbour = index > 0 ? index - 1 : index + 1;
    const sizes = [...parent.sizes];
    sizes[neighbour] = (sizes[neighbour] ?? 0) + (sizes[index] ?? 0);
    withSizes = replaceAt<DocGroup>(value.root, parentPath, { ...parent, sizes }) ?? value.root;
  }
  const root = replaceAt<DocGroup>(withSizes, path, null) ?? withSizes;
  return normalize({ ...value, root, focusedGroup: focus });
}

function place(
  value: DocumentLayoutValue,
  tab: string,
  target: DocDropTarget,
  arriving: boolean,
): DocumentLayoutValue {
  const source = groupOf(value, tab);
  if ((!source && !arriving) || (source && arriving)) return value;
  const destination = findGroup(value, target.group);
  if (!destination) return value;

  if (target.kind === "split") {
    if (source && source.id === destination.id && source.tabs.length === 1) return value;
    const id = mintGroupId(value.root);
    const without = source ? removeTab(value, tab) : value;
    const path = pathOfGroup(without.root, destination.id);
    if (!path) return value;
    const root = insertBeside<DocGroup>(
      without.root,
      path,
      target.side,
      { kind: "group", id, tabs: [tab], active: tab },
      1,
      1,
    );
    return normalize({ ...without, root, focusedGroup: id });
  }

  const index = target.kind === "strip" ? target.index : Number.MAX_SAFE_INTEGER;
  if (source && source.id === destination.id) {
    const from = source.tabs.indexOf(tab);
    const tabs = source.tabs.filter((id) => id !== tab);
    const at = Math.max(0, Math.min(from < index ? index - 1 : index, tabs.length));
    tabs.splice(at, 0, tab);
    const path = requiredValue(
      pathOfGroup(value.root, source.id),
      "document-layout-model.ts: expected pathOfGroup(value.root, source.id)",
    );
    const root =
      replaceAt<DocGroup>(value.root, path, { ...source, tabs, active: tab }) ?? value.root;
    return normalize({ ...value, root, focusedGroup: source.id });
  }

  const without = source ? removeTab(value, tab) : value;
  const group = findGroup(without, destination.id);
  const path = group ? pathOfGroup(without.root, group.id) : null;
  if (!group || !path) return value;
  const tabs = [...group.tabs];
  tabs.splice(Math.max(0, Math.min(index, tabs.length)), 0, tab);
  const root = replaceAt<DocGroup>(without.root, path, { ...group, tabs, active: tab });
  return normalize({ ...without, root: root ?? without.root, focusedGroup: group.id });
}

/** Move a tab the layout has to `target`. The tab becomes active and its
 *  destination group takes the focus. A strip index counts the strip as
 *  displayed, the moved tab included. */
export function moveTab(
  value: DocumentLayoutValue,
  tab: string,
  target: DocDropTarget,
): DocumentLayoutValue {
  return place(value, tab, target, false);
}

/** Place a tab the layout does not have yet (one arriving from elsewhere). */
export function insertTab(
  value: DocumentLayoutValue,
  tab: string,
  target: DocDropTarget,
): DocumentLayoutValue {
  return place(value, tab, target, true);
}

/** What a drop at `target` will really do with `tab`: splitting a tab off
 *  its own lone group cannot happen, so it reads as a join (a drag preview
 *  must not promise a split the drop will refuse). */
export function effectiveTarget(
  value: DocumentLayoutValue,
  tab: string,
  target: DocDropTarget,
): DocDropTarget {
  if (target.kind !== "split") return target;
  const source = groupOf(value, tab);
  if (source && source.id === target.group && source.tabs.length === 1)
    return { kind: "join", group: target.group };
  return target;
}

/** Move a tab into a new group on `side` of its own. A group's only tab
 *  cannot be split off it. */
export function splitTab(
  value: DocumentLayoutValue,
  tab: string,
  side: DocSide,
): DocumentLayoutValue {
  const group = groupOf(value, tab);
  if (!group || group.tabs.length < 2) return value;
  return moveTab(value, tab, { kind: "split", group: group.id, side });
}

/** The group beside `group` in `direction`, by the tree's structure: the
 *  nearest split along that axis where the group has a sibling that way, then
 *  that sibling's group nearest the edge being crossed. */
export function neighbourGroup(
  value: DocumentLayoutValue,
  group: string,
  direction: DocDirection,
): DocGroup | null {
  const path = pathOfGroup(value.root, group);
  if (!path) return null;
  const axis = direction === "left" || direction === "right" ? "x" : "y";
  const step = direction === "left" || direction === "up" ? -1 : 1;
  for (let depth = path.length - 1; depth >= 0; depth--) {
    const parent = nodeAt<DocGroup>(value.root, path.slice(0, depth));
    if (!parent || !isSplit(parent) || parent.axis !== axis) continue;
    const sibling = itemAt(parent.children, requiredItem(path, depth) + step);
    if (sibling) return edgeGroup(sibling, axis, step);
  }
  return null;
}

function edgeGroup(node: DocTree, axis: "x" | "y", step: number): DocGroup {
  if (!isSplit(node)) return node;
  const child =
    node.axis === axis && step < 0
      ? requiredItem(node.children, node.children.length - 1)
      : requiredItem(node.children, 0);
  return edgeGroup(child, axis, step);
}

export function resizeAt(
  value: DocumentLayoutValue,
  path: SplitPath,
  sizes: readonly number[],
): DocumentLayoutValue {
  const root = splitResizeAt<DocGroup>(value.root, path, sizes);
  if (root === value.root) return value;
  return normalize({ ...value, root });
}

/** A new window's frame pulled inside `area` (the desktop's work area — the
 *  screen less the taskbar — in pixels): shrunk to it when larger, then
 *  shifted so all of it shows. An unknown area (no
 *  screen installed) leaves `rect` alone. */
export function fitWindowRect(
  rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  area: {
    readonly left?: number;
    readonly top?: number;
    readonly width: number;
    readonly height: number;
  },
): { x: number; y: number; width: number; height: number } {
  if (!(area.width > 0) || !(area.height > 0)) return rect;
  const left = area.left ?? 0;
  const top = area.top ?? 0;
  const width = Math.min(rect.width, area.width);
  const height = Math.min(rect.height, area.height);
  return {
    x: Math.round(Math.max(left, Math.min(rect.x, left + area.width - width))),
    y: Math.round(Math.max(top, Math.min(rect.y, top + area.height - height))),
    width,
    height,
  };
}

// ── Regions ─────────────────────────────────────────────────────────────────

function contains(rect: DocRect, x: number, y: number): boolean {
  return (
    x >= rect.left && x < rect.left + rect.width && y >= rect.top && y < rect.top + rect.height
  );
}

/** The drop target under (x, y): a strip inserts before the first tab whose
 *  centre is past the point along its axis; a pane splits toward the nearest
 *  edge when the point is within `DOC_SPLIT_BAND` of it, and joins otherwise. */
export function regionAt(
  rects: readonly DocGroupRects[],
  x: number,
  y: number,
): DocDropTarget | null {
  for (const entry of rects) {
    if (!contains(entry.strip, x, y)) continue;
    const index =
      entry.stripAxis === "y"
        ? entry.tabs.filter((tab) => tab.rect.top + tab.rect.height / 2 < y).length
        : entry.tabs.filter((tab) => tab.rect.left + tab.rect.width / 2 < x).length;
    return { kind: "strip", group: entry.group, index };
  }
  for (const entry of rects) {
    const pane = entry.pane;
    if (!contains(pane, x, y) || pane.width <= 0 || pane.height <= 0) continue;
    const distances: [DocSide, number][] = [
      ["left", (x - pane.left) / pane.width],
      ["right", (pane.left + pane.width - x) / pane.width],
      ["top", (y - pane.top) / pane.height],
      ["bottom", (pane.top + pane.height - y) / pane.height],
    ];
    const [side, distance] = distances.reduce((best, next) => (next[1] < best[1] ? next : best));
    if (distance < DOC_SPLIT_BAND) return { kind: "split", group: entry.group, side };
    return { kind: "join", group: entry.group };
  }
  return null;
}

/** The area a drop at `target` would take: the half of the pane a split would
 *  occupy, the whole pane for a join, a 2px insertion bar for a strip. */
export function previewRect(
  rects: readonly DocGroupRects[],
  target: DocDropTarget,
): DocRect | null {
  const entry = rects.find((candidate) => candidate.group === target.group);
  if (!entry) return null;
  const pane = entry.pane;
  if (target.kind === "join") return pane;
  if (target.kind === "split") {
    const halfW = pane.width / 2;
    const halfH = pane.height / 2;
    if (target.side === "left") return { ...pane, width: halfW };
    if (target.side === "right") return { ...pane, left: pane.left + halfW, width: halfW };
    if (target.side === "top") return { ...pane, height: halfH };
    return { ...pane, top: pane.top + halfH, height: halfH };
  }
  const tabs = entry.tabs;
  const at = itemAt(tabs, target.index);
  const last = itemAt(tabs, tabs.length - 1);
  if (entry.stripAxis === "y") {
    const y = at ? at.rect.top : last ? last.rect.top + last.rect.height : entry.strip.top;
    return { left: entry.strip.left, top: y - 1, width: entry.strip.width, height: 2 };
  }
  const x = at ? at.rect.left : last ? last.rect.left + last.rect.width : entry.strip.left;
  return { left: x - 1, top: entry.strip.top, width: 2, height: entry.strip.height };
}

// ── Invariant check (tests + development assertions) ────────────────────────

/** The list of invariant violations in `value`; empty when it is well formed. */
export function violations(value: DocumentLayoutValue): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const ids = new Set<string>();
  const lone = !isSplit(value.root);
  const walk = (node: DocTree, parentAxis: "x" | "y" | null) => {
    if (isSplit(node)) {
      if (node.children.length < 2) problems.push("split with fewer than two children");
      if (node.sizes.length !== node.children.length) problems.push("sizes/children mismatch");
      if (node.axis === parentAxis) problems.push("same-axis nested split");
      if (!node.sizes.every((size) => Number.isFinite(size) && size > 0))
        problems.push("non-positive size");
      for (const child of node.children) walk(child, node.axis);
      return;
    }
    const group = node;
    if (ids.has(group.id)) problems.push(`group id ${group.id} appears twice`);
    ids.add(group.id);
    if (!group.tabs.length && !lone) problems.push(`empty group ${group.id}`);
    for (const tab of group.tabs) {
      if (seen.has(tab)) problems.push(`tab ${tab} appears twice`);
      seen.add(tab);
    }
    if (group.tabs.length ? !group.tabs.includes(group.active ?? "") : group.active !== null)
      problems.push(`active ${String(group.active)} is not in group ${group.id}`);
  };
  walk(value.root, null);
  if (!ids.has(value.focusedGroup))
    problems.push(`focused group ${value.focusedGroup} is not in the tree`);
  return problems;
}

// ── Stored layouts (persistence) ────────────────────────────────────────────

/** A torn-off editor window: its frame, in desktop pixels, and arrangement. */
export interface StoredDocumentWindow {
  readonly rect: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly value: DocumentLayoutValue;
}

/** What a persisting layout stores: its own arrangement and its windows'. */
export interface StoredDocumentLayout {
  readonly version: 1;
  readonly main: DocumentLayoutValue;
  readonly windows: readonly StoredDocumentWindow[];
}

export function serializeStoredLayout(stored: StoredDocumentLayout): string {
  return JSON.stringify(stored);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseTree(raw: unknown, depth: number): DocTree | null {
  if (!isRecord(raw) || depth > 32) return null;
  if (raw.kind === "group") {
    if (typeof raw.id !== "string" || !Array.isArray(raw.tabs)) return null;
    if (!raw.tabs.every((tab) => typeof tab === "string")) return null;
    if (raw.active !== null && typeof raw.active !== "string") return null;
    return { kind: "group", id: raw.id, tabs: raw.tabs, active: raw.active };
  }
  if (raw.kind !== "split" || (raw.axis !== "x" && raw.axis !== "y")) return null;
  if (!Array.isArray(raw.children) || !Array.isArray(raw.sizes)) return null;
  if (raw.children.length !== raw.sizes.length) return null;
  if (!raw.sizes.every((size) => typeof size === "number" && Number.isFinite(size) && size > 0))
    return null;
  const children: DocTree[] = [];
  for (const child of raw.children) {
    const parsed = parseTree(child, depth + 1);
    if (!parsed) return null;
    children.push(parsed);
  }
  return { kind: "split", axis: raw.axis, children, sizes: raw.sizes as number[] };
}

/** A stored arrangement, or null when it is not one that holds. */
function parseValue(raw: unknown): DocumentLayoutValue | null {
  if (!isRecord(raw) || raw.version !== 1 || typeof raw.focusedGroup !== "string") return null;
  const root = parseTree(raw.root, 0);
  if (!root) return null;
  const value = normalize({ version: 1, root, focusedGroup: raw.focusedGroup });
  return violations(value).length ? null : value;
}

function parseRect(raw: unknown): StoredDocumentWindow["rect"] | null {
  if (!isRecord(raw)) return null;
  const { x, y, width, height } = raw;
  const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
  if (!finite(x) || !finite(y) || !finite(width) || !finite(height)) return null;
  if (width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

/** Parse what `serializeStoredLayout` wrote. Never throws: unreadable text is
 *  null (nothing stored); a broken window is dropped; a tab stored in two
 *  places stays in the first (main, then the windows in order), and a window
 *  left with no tabs is dropped. */
export function parseStoredLayout(text: string | null | undefined): StoredDocumentLayout | null {
  if (!text) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw) || raw.version !== 1) return null;
  const main = parseValue(raw.main);
  if (!main) return null;
  const seen = new Set(tabsIn(main));
  const windows: StoredDocumentWindow[] = [];
  for (const entry of Array.isArray(raw.windows) ? raw.windows : []) {
    if (!isRecord(entry)) continue;
    const rect = parseRect(entry.rect);
    let value = parseValue(entry.value);
    if (!rect || !value) continue;
    for (const tab of tabsIn(value)) if (seen.has(tab)) value = removeTab(value, tab);
    const tabs = tabsIn(value);
    if (!tabs.length) continue;
    for (const tab of tabs) seen.add(tab);
    windows.push({ rect, value });
  }
  return { version: 1, main, windows };
}

/** Every tab id a stored layout holds: main's, then each window's. */
export function storedTabs(stored: StoredDocumentLayout): string[] {
  const ids = [...tabsIn(stored.main), ...stored.windows.flatMap((w) => tabsIn(w.value))];
  return ids.filter((id, index) => ids.indexOf(id) === index);
}
