// DockLayout's arrangement, as a pure value (Wrench roadmap I6).
//
// A dock layout is a tree of `split | tabs | center` plus the closed panels
// and where each would return to. Every operation is `(value, …) => value`,
// ends in `normalize`, and keeps the identity of every subtree it did not
// touch — the widget keys its retained shell on node identity, so an
// untouched group keeps its live frame across an unrelated re-dock.
//
// Size units. A split that holds the center (directly or in a descendant) is
// a "center split": the child on the center's branch flexes (its size is the
// constant 1) and every other child is a fixed pixel extent. A split with no
// center below it is a "weight split": sizes are relative weights. The rule
// is derived from the tree, never stored, so a panel moving across the two
// kinds cannot leave a stale unit behind.
//
// Auto-hide (roadmap I11, D1). A pinned-away panel leaves the tree for one of
// the four edge strips (`autoHide`) and slides out over the layout on demand.
// It remembers where it was docked in `lastPosition` — the same anchor a
// closed panel returns to — so unpinning puts it back. Its slide-out extent
// lives in `autoHideSize` and outlives an unpin, so a re-pin comes back at the
// size the user left it.
//
// Floating (D2). A floated panel leaves the tree for `floating`, an ordered
// list of tool windows with their screen geometry, and — like a pinned one —
// remembers where it was docked so closing the tool window (or `dockFloating`
// without a target) puts it back. Every panel id sits in exactly one of: the
// tree, an edge strip, `floating`, `hidden`.
//
// No widget, renderer, or storage import belongs here: this module loads
// headless under `bun test`.

/** An edge of a dock layout. */
export type DockSide = "left" | "right" | "top" | "bottom";
/** The direction a split lays its children out: `x` side by side, `y` stacked. */
export type DockAxis = "x" | "y";

export const DOCK_SIDES: readonly DockSide[] = ["left", "right", "top", "bottom"];
const SIDES = DOCK_SIDES;

/** Children side by side (`x`) or stacked (`y`), each with its size. */
export interface DockSplit {
  /** What the node is. */
  readonly kind: "split";
  /** `x` side by side, `y` stacked. */
  readonly axis: DockAxis;
  /** The nodes it lays out. */
  readonly children: readonly DockTree[];
  /** One size per child: pixels for a panel beside the center, else a weight. */
  readonly sizes: readonly number[];
}

/** Panels tabbed together in one group. */
export interface DockTabs {
  /** What the node is. */
  readonly kind: "tabs";
  /** The panels' ids, in tab order. */
  readonly panels: readonly string[];
  /** The id of the panel in front. */
  readonly active: string;
}

/** The work area (`DockLayout.center`), which never docks or closes. */
export interface DockCenter {
  /** What the node is. */
  readonly kind: "center";
}

/** One node of a dock arrangement: a split, a tab group, or the center. */
export type DockTree = DockSplit | DockTabs | DockCenter;

/** The token that stands for the center well wherever panel ids are listed. */
export const DOCK_CENTER = "\u0000center";

/** Where a closed panel returns to. */
export type DockAnchor =
  | {
      /** How it returns: `tab` beside another panel, or `beside` them in a
       *  group of its own. */
      readonly kind: "tab";
      /** The panel it was tabbed with. */
      readonly beside: string;
      /** Its tab position. */
      readonly index: number;
    }
  | {
      /** How it returns: `tab` beside another panel, or `beside` them in a
       *  group of its own. */
      readonly kind: "beside";
      /** Every leaf of the neighbouring subtree (panel ids, or DOCK_CENTER). */
      readonly of: readonly string[];
      /** The side of them it sat on. */
      readonly side: DockSide;
      /** Pixel extent when the slot was a fixed one. */
      readonly px?: number;
      /** Share of the combined extent when the slot was a weight. */
      readonly share?: number;
    };

/** A panel floating in a tool window, and where. */
export interface DockFloating {
  /** The panel's id. */
  readonly panel: string;
  /** The window's left edge, in desktop pixels. */
  readonly x: number;
  /** The window's top edge, in desktop pixels. */
  readonly y: number;
  /** The window's width, in pixels. */
  readonly width: number;
  /** The window's height, in pixels. */
  readonly height: number;
}

/** The auto-hidden panels on each edge strip, in strip order. */
export interface DockAutoHide {
  /** The left strip's panels. */
  readonly left: readonly string[];
  /** The right strip's panels. */
  readonly right: readonly string[];
  /** The top strip's panels. */
  readonly top: readonly string[];
  /** The bottom strip's panels. */
  readonly bottom: readonly string[];
}

/** A dock layout's whole arrangement: what `DockLayout` shows and stores.
 *  Build one with `dockLayout(dockSplit(…))`; `closePanel`, `pinPanel` and
 *  `floatPanel` derive others from it.
 *
 *  @wren-value */
export interface DockLayoutValue {
  /** The format's version. */
  readonly version: 1;
  /** The docked arrangement. */
  readonly root: DockTree;
  /** Closed panels. */
  readonly hidden: readonly string[];
  /** Where each closed panel returns to, by id. */
  readonly lastPosition: Readonly<Record<string, DockAnchor>>;
  /** Auto-hidden panels, per edge strip, in strip order. */
  readonly autoHide: DockAutoHide;
  /** Slide-out extent (px) per panel; kept after an unpin. */
  readonly autoHideSize: Readonly<Record<string, number>>;
  /** Floating tool windows, in stacking order (last is the most recent), with
   *  their screen geometry. */
  readonly floating: readonly DockFloating[];
}

export type DockPath = readonly number[];

export type DropTarget =
  | { readonly kind: "edge"; readonly side: DockSide }
  | { readonly kind: "group"; readonly groupPath: DockPath; readonly zone: DockSide | "center" }
  | { readonly kind: "centerEdge"; readonly side: DockSide };

export const DOCK_MIN_PX = 80;
export const DOCK_DEFAULT_PX = 200;
const MIN_WEIGHT = 0.05;

const EMPTY_AUTO_HIDE: DockLayoutValue["autoHide"] = Object.freeze({
  left: Object.freeze([]) as readonly string[],
  right: Object.freeze([]) as readonly string[],
  top: Object.freeze([]) as readonly string[],
  bottom: Object.freeze([]) as readonly string[],
});

// ── Construction helpers ────────────────────────────────────────────────────

/** The center node: where `DockLayout.center`'s work area sits. */
export function dockCenter(): DockTree {
  return CENTER;
}
const CENTER: DockCenter = Object.freeze({ kind: "center" });

/** A tab group of `panels`, `active` in front (by default the first). */
export function dockTabs(panels: readonly string[], active?: string): DockTree {
  return { kind: "tabs", panels: [...panels], active: active ?? panels[0] ?? "" };
}

/** `children` side by side (`x`) or stacked (`y`), with one size each: a
 *  panel beside the center in pixels, anything else a weight. */
export function dockSplit(
  axis: DockAxis,
  children: readonly DockTree[],
  sizes: readonly number[],
): DockTree {
  return { kind: "split", axis, children: [...children], sizes: [...sizes] };
}

/** A whole arrangement from its docked tree; `hidden` panels start closed. */
export function dockLayout(root: DockTree, hidden: readonly string[] = []): DockLayoutValue {
  return normalize({
    version: 1,
    root,
    hidden: [...hidden],
    lastPosition: {},
    autoHide: EMPTY_AUTO_HIDE,
    autoHideSize: {},
    floating: [],
  });
}

// ── Queries ─────────────────────────────────────────────────────────────────

export function hasCenter(node: DockTree): boolean {
  if (node.kind === "center") return true;
  if (node.kind === "tabs") return false;
  return node.children.some(hasCenter);
}

/** Panel ids in the tree, in depth-first order. */
export function panelsIn(node: DockTree): string[] {
  if (node.kind === "center") return [];
  if (node.kind === "tabs") return [...node.panels];
  return node.children.flatMap(panelsIn);
}

function leavesOf(node: DockTree): string[] {
  if (node.kind === "center") return [DOCK_CENTER];
  if (node.kind === "tabs") return [...node.panels];
  return node.children.flatMap(leavesOf);
}

export function nodeAt(root: DockTree, path: DockPath): DockTree | null {
  let node: DockTree = root;
  for (const index of path) {
    if (node.kind !== "split") return null;
    const next = node.children[index];
    if (!next) return null;
    node = next;
  }
  return node;
}

export function pathOfPanel(root: DockTree, panel: string): DockPath | null {
  return findPath(root, (node) => node.kind === "tabs" && node.panels.includes(panel));
}

export function pathOfCenter(root: DockTree): DockPath | null {
  return findPath(root, (node) => node.kind === "center");
}

function findPath(node: DockTree, match: (node: DockTree) => boolean): DockPath | null {
  if (match(node)) return [];
  if (node.kind !== "split") return null;
  for (let index = 0; index < node.children.length; index++) {
    const found = findPath(node.children[index]!, match);
    if (found) return [index, ...found];
  }
  return null;
}

/** Docked in the tree (not auto-hidden, not closed). */
export function isPanelVisible(value: DockLayoutValue, panel: string): boolean {
  return pathOfPanel(value.root, panel) !== null;
}

/** The edge strip an auto-hidden panel sits in, or null. */
export function autoHideSideOf(value: DockLayoutValue, panel: string): DockSide | null {
  return SIDES.find((side) => value.autoHide[side].includes(panel)) ?? null;
}

/** The floating entry for `panel`, or null when it is not floating. */
export function floatingOf(value: DockLayoutValue, panel: string): DockFloating | null {
  return value.floating.find((entry) => entry.panel === panel) ?? null;
}

/** Docked, auto-hidden, or floating — anything but closed. What a View menu
 *  checks. */
export function isPanelOpen(value: DockLayoutValue, panel: string): boolean {
  return (
    isPanelVisible(value, panel) ||
    autoHideSideOf(value, panel) !== null ||
    floatingOf(value, panel) !== null
  );
}

/** The edge of the layout a docked panel is nearest: which side of the center
 *  it sits on, read off the lowest split that separates the two. */
export function nearestSide(root: DockTree, panel: string): DockSide {
  const own = pathOfPanel(root, panel);
  const center = pathOfCenter(root);
  if (!own || !center) return "right";
  let depth = 0;
  while (own[depth] !== undefined && own[depth] === center[depth]) depth++;
  const split = nodeAt(root, own.slice(0, depth));
  if (!split || split.kind !== "split") return "right";
  const before = own[depth]! < center[depth]!;
  return split.axis === "x" ? (before ? "left" : "right") : before ? "top" : "bottom";
}

/** Every tab group with its path, depth-first. */
export function groupsIn(root: DockTree): { path: DockPath; group: DockTabs }[] {
  const out: { path: DockPath; group: DockTabs }[] = [];
  const walk = (node: DockTree, path: DockPath) => {
    if (node.kind === "tabs") out.push({ path, group: node });
    else if (node.kind === "split") node.children.forEach((child, i) => walk(child, [...path, i]));
  };
  walk(root, []);
  return out;
}

// ── Normalize ───────────────────────────────────────────────────────────────

function sameArray<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function finitePositive(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Normalize one subtree. `seen` de-duplicates panel ids; `center` records
 *  whether the single center has been kept yet. Returns null for a subtree
 *  that normalizes away (an empty group, a second center). Returns the SAME
 *  object when nothing changed. */
function normalizeTree(
  node: DockTree,
  seen: Set<string>,
  center: { kept: boolean },
): DockTree | null {
  if (node.kind === "center") {
    if (center.kept) return null;
    center.kept = true;
    return node;
  }
  if (node.kind === "tabs") {
    const panels = node.panels.filter((panel) => {
      if (typeof panel !== "string" || !panel || panel === DOCK_CENTER || seen.has(panel))
        return false;
      seen.add(panel);
      return true;
    });
    if (!panels.length) return null;
    const active = panels.includes(node.active) ? node.active : panels[0]!;
    if (active === node.active && sameArray(panels, node.panels)) return node;
    return { kind: "tabs", panels, active };
  }

  const children: DockTree[] = [];
  const sizes: number[] = [];
  node.children.forEach((child, index) => {
    const next = normalizeTree(child, seen, center);
    if (!next) return;
    const slot = node.sizes[index];
    if (next.kind === "split" && next.axis === node.axis) {
      // Merge a same-axis child into this split. A center split's sizes are
      // already in this split's units (pixels, and the flexing branch); a
      // weight split divides the slot it occupied in proportion.
      if (hasCenter(next)) {
        children.push(...next.children);
        sizes.push(...next.sizes);
      } else {
        const total = next.sizes.reduce((sum, size) => sum + finitePositive(size, 1), 0);
        const extent = finitePositive(slot, 1);
        next.children.forEach((grandchild, i) => {
          children.push(grandchild);
          sizes.push((extent * finitePositive(next.sizes[i], 1)) / total);
        });
      }
      return;
    }
    children.push(next);
    sizes.push(finitePositive(slot, 1));
  });

  if (!children.length) return null;
  if (children.length === 1) return children[0]!;

  const centered = children.some(hasCenter);
  const clamped = sizes.map((size, index) => {
    if (centered) return hasCenter(children[index]!) ? 1 : Math.max(DOCK_MIN_PX, Math.round(size));
    return Math.max(MIN_WEIGHT, size);
  });
  if (sameArray(children, node.children) && sameArray(clamped, node.sizes)) return node;
  return { kind: "split", axis: node.axis, children, sizes: clamped };
}

/** Enforce the invariants: exactly one center, no empty groups, no
 *  single-child splits, no same-axis nested splits, each panel id at most
 *  once, `hidden` disjoint from the tree, sizes clamped. Returns the same
 *  value object when it already holds. */
export function normalize(value: DockLayoutValue): DockLayoutValue {
  const seen = new Set<string>();
  const center = { kept: false };
  let root = normalizeTree(value.root, seen, center) ?? CENTER;
  if (!center.kept) {
    // A layout that lost its center gets one back as the flexing first child.
    root = normalizeTree(
      { kind: "split", axis: "x", children: [CENTER, root], sizes: [1, DOCK_DEFAULT_PX] },
      new Set(),
      { kept: false },
    )!;
  }
  // Precedence: the tree, then an edge strip, then `floating`, then `hidden`.
  let autoHideChanged = false;
  const stripped = {} as { -readonly [S in DockSide]: readonly string[] };
  for (const side of SIDES) {
    const list = value.autoHide[side].filter((panel) => {
      if (typeof panel !== "string" || !panel || panel === DOCK_CENTER || seen.has(panel))
        return false;
      seen.add(panel);
      return true;
    });
    const same = sameArray(list, value.autoHide[side]);
    stripped[side] = same ? value.autoHide[side] : list;
    autoHideChanged ||= !same;
  }
  const floating = value.floating.filter((entry) => {
    const panel = entry.panel;
    if (typeof panel !== "string" || !panel || panel === DOCK_CENTER || seen.has(panel))
      return false;
    seen.add(panel);
    return true;
  });
  const sameFloating = sameArray(floating, value.floating);
  const hiddenSeen = new Set<string>();
  const hidden = value.hidden.filter((panel) => {
    if (typeof panel !== "string" || !panel || seen.has(panel) || hiddenSeen.has(panel))
      return false;
    hiddenSeen.add(panel);
    return true;
  });
  const sameHidden = sameArray(hidden, value.hidden);
  if (root === value.root && sameHidden && !autoHideChanged && sameFloating) return value;
  return {
    ...value,
    root,
    hidden: sameHidden ? value.hidden : hidden,
    autoHide: autoHideChanged ? stripped : value.autoHide,
    floating: sameFloating ? value.floating : floating,
  };
}

// ── Tree edits (path-copying) ───────────────────────────────────────────────

function replaceAt(root: DockTree, path: DockPath, next: DockTree | null): DockTree | null {
  if (!path.length) return next;
  if (root.kind !== "split") return root;
  const [index, ...rest] = path;
  const child = root.children[index!];
  if (!child) return root;
  const replaced = replaceAt(child, rest, next);
  if (replaced === child) return root;
  const children = root.children.slice();
  const sizes = root.sizes.slice();
  if (replaced) children[index!] = replaced;
  else {
    children.splice(index!, 1);
    sizes.splice(index!, 1);
  }
  return { kind: "split", axis: root.axis, children, sizes };
}

function withoutPanel(root: DockTree, panel: string): DockTree {
  const path = pathOfPanel(root, panel);
  if (!path) return root;
  const group = nodeAt(root, path) as DockTabs;
  const panels = group.panels.filter((id) => id !== panel);
  const next: DockTabs | null = panels.length
    ? {
        kind: "tabs",
        panels,
        active:
          group.active === panel
            ? panels[Math.min(group.panels.indexOf(panel), panels.length - 1)]!
            : group.active,
      }
    : null;
  return replaceAt(root, path, next) ?? CENTER;
}

const SIDE_AXIS: Record<DockSide, DockAxis> = { left: "x", right: "x", top: "y", bottom: "y" };
const SIDE_BEFORE: Record<DockSide, boolean> = {
  left: true,
  top: true,
  right: false,
  bottom: false,
};

/** Replace the subtree at `path` with a split of `[inserted, subtree]` (or the
 *  reverse). `normalize` then merges it into a same-axis parent. */
function insertBeside(
  root: DockTree,
  path: DockPath,
  side: DockSide,
  inserted: DockTree,
  size: { px?: number; share?: number },
): DockTree {
  const target = nodeAt(root, path);
  if (!target) return root;
  let insertedSize: number;
  let targetSize: number;
  if (hasCenter(target)) {
    insertedSize = finitePositive(size.px, DOCK_DEFAULT_PX);
    targetSize = 1;
  } else {
    const share = Math.min(0.9, Math.max(0.1, finitePositive(size.share, 0.5)));
    insertedSize = share;
    targetSize = 1 - share;
  }
  const before = SIDE_BEFORE[side];
  const split: DockSplit = {
    kind: "split",
    axis: SIDE_AXIS[side],
    children: before ? [inserted, target] : [target, inserted],
    sizes: before ? [insertedSize, targetSize] : [targetSize, insertedSize],
  };
  return replaceAt(root, path, split) ?? root;
}

/** The smallest subtree containing every listed leaf that still exists. */
function commonPath(root: DockTree, leaves: readonly string[]): DockPath | null {
  const paths: DockPath[] = [];
  for (const leaf of leaves) {
    const path = leaf === DOCK_CENTER ? pathOfCenter(root) : pathOfPanel(root, leaf);
    if (path) paths.push(path);
  }
  if (!paths.length) return null;
  const common: number[] = [];
  for (let depth = 0; ; depth++) {
    const index = paths[0]![depth];
    if (index === undefined || paths.some((path) => path[depth] !== index)) break;
    common.push(index);
  }
  return common;
}

/** Describe where `panel` sits, in terms that survive other panels moving. */
export function anchorOf(root: DockTree, panel: string): DockAnchor | null {
  const path = pathOfPanel(root, panel);
  if (!path) return null;
  const group = nodeAt(root, path) as DockTabs;
  if (group.panels.length > 1) {
    const index = group.panels.indexOf(panel);
    const beside = group.panels[index === 0 ? 1 : index - 1]!;
    return { kind: "tab", beside, index };
  }
  if (!path.length) return null;
  const parentPath = path.slice(0, -1);
  const parent = nodeAt(root, parentPath) as DockSplit;
  const index = path[path.length - 1]!;
  const neighbourIndex = index > 0 ? index - 1 : index + 1;
  const neighbour = parent.children[neighbourIndex]!;
  const side: DockSide =
    parent.axis === "x" ? (index > 0 ? "right" : "left") : index > 0 ? "bottom" : "top";
  const own = parent.sizes[index]!;
  if (parent.children.some(hasCenter)) {
    return { kind: "beside", of: leavesOf(neighbour), side, px: own };
  }
  const share = own / (own + parent.sizes[neighbourIndex]!);
  return { kind: "beside", of: leavesOf(neighbour), side, share };
}

function placeByAnchor(root: DockTree, panel: string, anchor: DockAnchor): DockTree | null {
  if (anchor.kind === "tab") {
    const path = pathOfPanel(root, anchor.beside);
    if (!path) return null;
    const group = nodeAt(root, path) as DockTabs;
    const panels = group.panels.slice();
    panels.splice(Math.max(0, Math.min(anchor.index, panels.length)), 0, panel);
    return replaceAt(root, path, { kind: "tabs", panels, active: panel });
  }
  const path = commonPath(root, anchor.of);
  if (!path) return null;
  return insertBeside(root, path, anchor.side, dockTabs([panel]), anchor);
}

// ── Operations ──────────────────────────────────────────────────────────────

/** `autoHide` without `panel`; the same object when it was not there. */
function unstrip(value: DockLayoutValue, panel: string): DockLayoutValue["autoHide"] {
  const side = autoHideSideOf(value, panel);
  if (!side) return value.autoHide;
  return { ...value.autoHide, [side]: value.autoHide[side].filter((id) => id !== panel) };
}

/** `floating` without `panel`; the same array when it was not floating. */
function unfloat(value: DockLayoutValue, panel: string): DockLayoutValue["floating"] {
  return floatingOf(value, panel)
    ? value.floating.filter((entry) => entry.panel !== panel)
    : value.floating;
}

function forget(record: DockLayoutValue["lastPosition"], panel: string) {
  if (!(panel in record)) return record;
  const { [panel]: _dropped, ...rest } = record;
  return rest;
}

/** Move (or first place) `panel` at `target`. A target naming the panel's own
 *  lone group is a no-op. */
export function dockPanel(
  value: DockLayoutValue,
  panel: string,
  target: DropTarget,
): DockLayoutValue {
  let reference: string | null = null;
  if (target.kind === "group") {
    const group = nodeAt(value.root, target.groupPath);
    if (!group || group.kind !== "tabs") return value;
    reference = group.panels.find((id) => id !== panel) ?? null;
    if (reference === null) return value; // dropped onto its own lone group
    if (target.zone === "center" && group.panels.includes(panel)) {
      return activatePanel(value, panel);
    }
  }

  let root = withoutPanel(value.root, panel);
  // Removing the panel can collapse splits, so paths are re-resolved against
  // the normalized tree rather than trusted from before the removal.
  root = normalize({ ...value, root }).root;
  const inserted = dockTabs([panel]);

  if (target.kind === "edge") {
    root = insertBeside(root, [], target.side, inserted, {});
  } else if (target.kind === "centerEdge") {
    root = insertBeside(root, pathOfCenter(root) ?? [], target.side, inserted, {});
  } else {
    const path = pathOfPanel(root, reference!);
    if (!path) return value;
    if (target.zone === "center") {
      const group = nodeAt(root, path) as DockTabs;
      root =
        replaceAt(root, path, {
          kind: "tabs",
          panels: [...group.panels, panel],
          active: panel,
        }) ?? root;
    } else root = insertBeside(root, path, target.zone, inserted, {});
  }

  return normalize({
    ...value,
    root,
    hidden: value.hidden.filter((id) => id !== panel),
    autoHide: unstrip(value, panel),
    floating: unfloat(value, panel),
    lastPosition: forget(value.lastPosition, panel),
  });
}

/** Close a docked, auto-hidden, or floating panel. An auto-hidden or floating
 *  one keeps the anchor it left the tree from, so reopening docks it where it
 *  last was docked. */
export function closePanel(value: DockLayoutValue, panel: string): DockLayoutValue {
  if (autoHideSideOf(value, panel) || floatingOf(value, panel)) {
    return normalize({
      ...value,
      autoHide: unstrip(value, panel),
      floating: unfloat(value, panel),
      hidden: [...value.hidden.filter((id) => id !== panel), panel],
    });
  }
  const anchor = anchorOf(value.root, panel);
  if (!pathOfPanel(value.root, panel)) return value;
  return normalize({
    ...value,
    root: withoutPanel(value.root, panel),
    hidden: [...value.hidden.filter((id) => id !== panel), panel],
    lastPosition: anchor ? { ...value.lastPosition, [panel]: anchor } : value.lastPosition,
  });
}

/** Where `panel` last sat, then — when that was a tab beside a panel that is
 *  itself out of the tree — where THAT panel last sat, and so on. Closing a
 *  whole tab group one panel at a time leaves every anchor but the last
 *  pointing at a closed neighbour; following the chain reopens any of them
 *  where the group was. */
function anchorChain(value: DockLayoutValue, panel: string): DockAnchor[] {
  const out: DockAnchor[] = [];
  const seen = new Set([panel]);
  let anchor: DockAnchor | undefined = value.lastPosition[panel];
  while (anchor) {
    out.push(anchor);
    if (anchor.kind !== "tab" || seen.has(anchor.beside)) break;
    seen.add(anchor.beside);
    anchor = value.lastPosition[anchor.beside];
  }
  return out;
}

/** The panels that shared `panel`'s tab group when they were closed: its
 *  component over tab anchors (either direction) in `lastPosition`,
 *  `panel` excluded. */
function tabMates(value: DockLayoutValue, panel: string): string[] {
  const edges = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    if (!edges.has(a)) edges.set(a, new Set());
    edges.get(a)!.add(b);
  };
  for (const [id, anchor] of Object.entries(value.lastPosition))
    if (anchor.kind === "tab") {
      link(id, anchor.beside);
      link(anchor.beside, id);
    }
  const seen = new Set([panel]);
  const queue = [panel];
  while (queue.length)
    for (const next of edges.get(queue.shift()!) ?? [])
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
  seen.delete(panel);
  return [...seen];
}

/** Dock `panel` (currently out of the tree) where it last sat (following a
 *  closed tab-mate's own anchor); failing that where the default layout puts
 *  it; failing that on the right edge. */
function redock(
  value: DockLayoutValue,
  panel: string,
  defaultLayout: DockLayoutValue | undefined,
): DockLayoutValue {
  // Its own anchor first (the exact tab index); then a tab-mate that is
  // already back (join its group); then the chain of closed mates' anchors.
  const mates = tabMates(value, panel);
  const mate = mates.find((id) => pathOfPanel(value.root, id)) ?? null;
  const [own, ...chain] = anchorChain(value, panel);
  const anchors = [
    own,
    ...(mate ? [{ kind: "tab" as const, beside: mate, index: Number.MAX_SAFE_INTEGER }] : []),
    ...chain,
    defaultLayout ? anchorOf(defaultLayout.root, panel) : null,
  ];
  let root: DockTree | null = null;
  for (const anchor of anchors) {
    root = anchor ? placeByAnchor(value.root, panel, anchor) : null;
    if (root) break;
  }
  root ??= insertBeside(value.root, [], "right", dockTabs([panel]), {});
  // Its closed tab-mates now reopen beside it: the anchors that tied them to
  // this panel's old place are gone with it.
  let lastPosition = forget(value.lastPosition, panel);
  for (const id of mates)
    if (value.hidden.includes(id))
      lastPosition = {
        ...lastPosition,
        [id]: { kind: "tab", beside: panel, index: Number.MAX_SAFE_INTEGER },
      };
  return normalize({
    ...value,
    root,
    hidden: value.hidden.filter((id) => id !== panel),
    autoHide: unstrip(value, panel),
    floating: unfloat(value, panel),
    lastPosition,
  });
}

/** Reopen a closed panel where it last sat; failing that where the default
 *  layout puts it; failing that on the right edge. A docked panel is just
 *  activated; an auto-hidden one (it slides out on demand) or a floating one
 *  is already open, so the value is unchanged. */
export function showPanel(
  value: DockLayoutValue,
  panel: string,
  defaultLayout?: DockLayoutValue,
): DockLayoutValue {
  if (pathOfPanel(value.root, panel)) return activatePanel(value, panel);
  if (autoHideSideOf(value, panel) || floatingOf(value, panel)) return value;
  return redock(value, panel, defaultLayout);
}

/** Auto-hide a docked panel into the edge strip on `side` (by default the
 *  edge it sits nearest). Its docked position is remembered for `unpinPanel`.
 *  An auto-hidden panel moves to `side` when one is given. */
export function pinPanel(value: DockLayoutValue, panel: string, side?: DockSide): DockLayoutValue {
  const current = autoHideSideOf(value, panel);
  if (current) {
    if (!side || side === current) return value;
    return normalize({
      ...value,
      autoHide: { ...unstrip(value, panel), [side]: [...value.autoHide[side], panel] },
    });
  }
  if (floatingOf(value, panel)) {
    // It keeps the anchor it floated from; with no side it goes to the right.
    return normalize({
      ...value,
      floating: unfloat(value, panel),
      autoHide: {
        ...value.autoHide,
        [side ?? "right"]: [...value.autoHide[side ?? "right"], panel],
      },
    });
  }
  const anchor = anchorOf(value.root, panel);
  if (!pathOfPanel(value.root, panel)) return value;
  const edge = side ?? nearestSide(value.root, panel);
  return normalize({
    ...value,
    root: withoutPanel(value.root, panel),
    autoHide: { ...value.autoHide, [edge]: [...value.autoHide[edge], panel] },
    lastPosition: anchor ? { ...value.lastPosition, [panel]: anchor } : value.lastPosition,
  });
}

/** Dock an auto-hidden panel back where it was pinned from (then where the
 *  default layout has it, then the right edge). */
export function unpinPanel(
  value: DockLayoutValue,
  panel: string,
  defaultLayout?: DockLayoutValue,
): DockLayoutValue {
  if (!autoHideSideOf(value, panel)) return value;
  return redock(value, panel, defaultLayout);
}

export interface DockFloatRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A float rect with finite coordinates and at least the minimum size, or
 *  null when it cannot be one. */
function floatRect(rect: DockFloatRect): DockFloatRect | null {
  const { x, y, width, height } = rect;
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.max(DOCK_MIN_PX, Math.round(width)),
    height: Math.max(DOCK_MIN_PX, Math.round(height)),
  };
}

/** How much of a floating tool window's titlebar must stay inside the work
 *  area, so a restored window can still be dragged after the viewport shrinks. */
const FLOAT_TITLE_MARGIN = 32;

/** Pull `rect` back inside `area` (the shell viewport, in pixels) so its
 *  titlebar stays reachable. A non-positive area — no viewport installed —
 *  returns `rect` unchanged. The window is shrunk to the area when it is
 *  larger, and shifted so at least `margin` pixels of the titlebar remain
 *  on screen. */
export function clampFloatRect(
  rect: DockFloatRect,
  area: { readonly width: number; readonly height: number },
  margin = FLOAT_TITLE_MARGIN,
): DockFloatRect {
  if (!(area.width > 0) || !(area.height > 0)) return rect;
  const geometry = floatRect(rect);
  if (!geometry) return rect;
  const inset = Math.min(Math.max(0, margin), area.width, area.height);
  const width = Math.min(geometry.width, Math.max(DOCK_MIN_PX, area.width));
  const height = Math.min(geometry.height, Math.max(DOCK_MIN_PX, area.height));
  const maxX = area.width - inset;
  const maxY = area.height - inset;
  const minX = Math.min(0, area.width - width);
  const minY = Math.min(0, area.height - height);
  return {
    x: Math.round(Math.min(maxX, Math.max(minX, geometry.x))),
    y: Math.round(Math.min(maxY, Math.max(minY, geometry.y))),
    width,
    height,
  };
}

/** Float `panel` in a tool window at `rect` (screen pixels). A docked panel
 *  remembers its slot, as pinning does, so `dockFloating` without a target
 *  returns it there; an auto-hidden one keeps the anchor it was pinned from.
 *  A floating panel just moves to `rect` and comes to the front. */
export function floatPanel(
  value: DockLayoutValue,
  panel: string,
  rect: DockFloatRect,
): DockLayoutValue {
  const geometry = floatRect(rect);
  if (!geometry || !panel || panel === DOCK_CENTER) return value;
  const entry: DockFloating = { panel, ...geometry };
  const floating = [...unfloat(value, panel), entry];
  if (floatingOf(value, panel)) return { ...value, floating };
  const anchor = pathOfPanel(value.root, panel) ? anchorOf(value.root, panel) : null;
  return normalize({
    ...value,
    root: withoutPanel(value.root, panel),
    autoHide: unstrip(value, panel),
    hidden: value.hidden.filter((id) => id !== panel),
    floating,
    lastPosition: anchor ? { ...value.lastPosition, [panel]: anchor } : value.lastPosition,
  });
}

/** Record a floating panel's new geometry (its window was moved or resized),
 *  keeping its place in the stacking order. */
export function moveFloating(
  value: DockLayoutValue,
  panel: string,
  rect: DockFloatRect,
): DockLayoutValue {
  const current = floatingOf(value, panel);
  const geometry = floatRect(rect);
  if (!current || !geometry) return value;
  if (
    current.x === geometry.x &&
    current.y === geometry.y &&
    current.width === geometry.width &&
    current.height === geometry.height
  )
    return value;
  return {
    ...value,
    floating: value.floating.map((entry) => (entry === current ? { panel, ...geometry } : entry)),
  };
}

/** Dock a floating panel: at `target` when given (a drop on the compass),
 *  otherwise back where it floated from (then where the default layout has
 *  it, then the right edge). */
export function dockFloating(
  value: DockLayoutValue,
  panel: string,
  target?: DropTarget | null,
  defaultLayout?: DockLayoutValue,
): DockLayoutValue {
  if (!floatingOf(value, panel)) return value;
  if (target) {
    const next = dockPanel(value, panel, target);
    if (next !== value) return next;
  }
  return redock(value, panel, defaultLayout);
}

/** Set an auto-hidden panel's slide-out extent, clamped to the minimum. */
export function resizeAutoHide(
  value: DockLayoutValue,
  panel: string,
  extent: number,
): DockLayoutValue {
  if (!Number.isFinite(extent) || extent <= 0) return value;
  const size = Math.max(DOCK_MIN_PX, Math.round(extent));
  if (value.autoHideSize[panel] === size) return value;
  return { ...value, autoHideSize: { ...value.autoHideSize, [panel]: size } };
}

/** The slide-out extent for `panel`. */
export function autoHideExtent(value: DockLayoutValue, panel: string): number {
  return value.autoHideSize[panel] ?? DOCK_DEFAULT_PX;
}

export function activatePanel(value: DockLayoutValue, panel: string): DockLayoutValue {
  const path = pathOfPanel(value.root, panel);
  if (!path) return value;
  const group = nodeAt(value.root, path) as DockTabs;
  if (group.active === panel) return value;
  const root = replaceAt(value.root, path, { ...group, active: panel }) ?? value.root;
  return { ...value, root };
}

export function resizeSplit(
  value: DockLayoutValue,
  path: DockPath,
  sizes: readonly number[],
): DockLayoutValue {
  const split = nodeAt(value.root, path);
  if (!split || split.kind !== "split" || sizes.length !== split.children.length) return value;
  if (!sizes.every((size) => Number.isFinite(size) && size > 0)) return value;
  const root = replaceAt(value.root, path, { ...split, sizes: [...sizes] }) ?? value.root;
  return normalize({ ...value, root });
}

export function reorderTab(
  value: DockLayoutValue,
  groupPath: DockPath,
  panel: string,
  index: number,
): DockLayoutValue {
  const group = nodeAt(value.root, groupPath);
  if (!group || group.kind !== "tabs" || !group.panels.includes(panel)) return value;
  const panels = group.panels.filter((id) => id !== panel);
  panels.splice(Math.max(0, Math.min(index, panels.length)), 0, panel);
  if (sameArray(panels, group.panels)) return value;
  const root = replaceAt(value.root, groupPath, { ...group, panels }) ?? value.root;
  return { ...value, root };
}

/** Place a panel the current value has never seen onto the default's
 *  auto-hide strip, copying that strip's slide-out size. `pinPanel` cannot
 *  do this: it no-ops unless the panel is already in the tree. */
function adoptDefaultAutoHide(
  value: DockLayoutValue,
  panel: string,
  side: DockSide,
  defaultLayout: DockLayoutValue,
): DockLayoutValue {
  const size = Math.max(
    DOCK_MIN_PX,
    Math.round(finitePositive(defaultLayout.autoHideSize[panel], DOCK_DEFAULT_PX)),
  );
  const autoHideSize =
    value.autoHideSize[panel] === size
      ? value.autoHideSize
      : { ...value.autoHideSize, [panel]: size };
  // pinPanel records the docked slot in lastPosition. A default-pinned panel
  // is no longer in the default tree, so unpin/redock can only find that
  // slot on the default value itself.
  const anchor = defaultLayout.lastPosition[panel];
  const lastPosition = anchor ? { ...value.lastPosition, [panel]: anchor } : value.lastPosition;
  return normalize({
    ...value,
    autoHide: { ...value.autoHide, [side]: [...value.autoHide[side], panel] },
    autoHideSize,
    lastPosition,
  });
}

/** Drop ids that are no longer registered; place newly registered panels
 *  where the default layout has them (closed if the default closes them,
 *  auto-hidden if the default pins them). A panel the persisted value
 *  already opens or closes stays as the user left it. */
export function reconcile(
  value: DockLayoutValue,
  registered: readonly string[],
  defaultLayout: DockLayoutValue,
): DockLayoutValue {
  const known = new Set(registered);
  let next = value;
  for (const panel of panelsIn(value.root)) {
    if (!known.has(panel)) next = { ...next, root: withoutPanel(next.root, panel) };
  }
  const hidden = next.hidden.filter((panel) => known.has(panel));
  const lastPosition = Object.fromEntries(
    Object.entries(next.lastPosition).filter(([panel]) => known.has(panel)),
  );
  const autoHideSize = Object.fromEntries(
    Object.entries(next.autoHideSize).filter(([panel]) => known.has(panel)),
  );
  const keep = (side: DockSide) => next.autoHide[side].filter((panel) => known.has(panel));
  const autoHide = {
    left: keep("left"),
    right: keep("right"),
    top: keep("top"),
    bottom: keep("bottom"),
  };
  const stripsChanged = SIDES.some((side) => autoHide[side].length !== next.autoHide[side].length);
  const floating = next.floating.filter((entry) => known.has(entry.panel));
  if (
    floating.length !== next.floating.length ||
    hidden.length !== next.hidden.length ||
    stripsChanged ||
    Object.keys(lastPosition).length !== Object.keys(next.lastPosition).length ||
    Object.keys(autoHideSize).length !== Object.keys(next.autoHideSize).length
  ) {
    next = {
      ...next,
      hidden,
      lastPosition,
      autoHideSize,
      autoHide: stripsChanged ? autoHide : next.autoHide,
      floating,
    };
  }
  next = normalize(next);
  for (const panel of registered) {
    if (isPanelOpen(next, panel) || next.hidden.includes(panel)) continue;
    if (defaultLayout.hidden.includes(panel)) {
      next = { ...next, hidden: [...next.hidden, panel] };
    } else {
      const side = autoHideSideOf(defaultLayout, panel);
      next = side
        ? adoptDefaultAutoHide(next, panel, side, defaultLayout)
        : showPanel(next, panel, defaultLayout);
    }
  }
  return next;
}

// ── Serialize / parse ───────────────────────────────────────────────────────

export function serialize(value: DockLayoutValue): string {
  return JSON.stringify(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSide(value: unknown): value is DockSide {
  return value === "left" || value === "right" || value === "top" || value === "bottom";
}

function parseTree(raw: unknown, depth: number): DockTree {
  if (!isRecord(raw) || depth > 32) throw new Error("bad node");
  if (raw.kind === "center") return CENTER;
  if (raw.kind === "tabs") {
    if (!Array.isArray(raw.panels) || !raw.panels.every((panel) => typeof panel === "string"))
      throw new Error("bad tabs");
    return {
      kind: "tabs",
      panels: raw.panels as string[],
      active: typeof raw.active === "string" ? raw.active : "",
    };
  }
  if (raw.kind === "split") {
    if (raw.axis !== "x" && raw.axis !== "y") throw new Error("bad axis");
    if (!Array.isArray(raw.children) || !Array.isArray(raw.sizes)) throw new Error("bad split");
    if (raw.children.length !== raw.sizes.length) throw new Error("bad sizes");
    if (!raw.sizes.every((size) => typeof size === "number" && Number.isFinite(size) && size > 0))
      throw new Error("bad size");
    return {
      kind: "split",
      axis: raw.axis,
      children: raw.children.map((child) => parseTree(child, depth + 1)),
      sizes: raw.sizes as number[],
    };
  }
  throw new Error("bad kind");
}

function parseAnchor(raw: unknown): DockAnchor | null {
  if (!isRecord(raw)) return null;
  if (raw.kind === "tab" && typeof raw.beside === "string" && typeof raw.index === "number") {
    return { kind: "tab", beside: raw.beside, index: raw.index };
  }
  if (
    raw.kind === "beside" &&
    Array.isArray(raw.of) &&
    raw.of.every((leaf) => typeof leaf === "string") &&
    isSide(raw.side)
  ) {
    return {
      kind: "beside",
      of: raw.of as string[],
      side: raw.side,
      ...(typeof raw.px === "number" && Number.isFinite(raw.px) ? { px: raw.px } : {}),
      ...(typeof raw.share === "number" && Number.isFinite(raw.share) ? { share: raw.share } : {}),
    };
  }
  return null;
}

function parseAutoHide(raw: unknown): DockLayoutValue["autoHide"] {
  if (!isRecord(raw)) return EMPTY_AUTO_HIDE;
  const strip = (list: unknown): readonly string[] =>
    Array.isArray(list) ? list.filter((panel): panel is string => typeof panel === "string") : [];
  return {
    left: strip(raw.left),
    right: strip(raw.right),
    top: strip(raw.top),
    bottom: strip(raw.bottom),
  };
}

function parseFloating(raw: unknown): DockFloating[] {
  if (!Array.isArray(raw)) return [];
  const out: DockFloating[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.panel !== "string") continue;
    const rect = floatRect({
      x: item.x as number,
      y: item.y as number,
      width: item.width as number,
      height: item.height as number,
    });
    if (rect && [item.x, item.y, item.width, item.height].every((n) => typeof n === "number"))
      out.push({ panel: item.panel, ...rect });
  }
  return out;
}

function parseSizes(raw: unknown): Record<string, number> {
  const sizes: Record<string, number> = {};
  if (!isRecord(raw)) return sizes;
  for (const [panel, size] of Object.entries(raw)) {
    if (typeof size === "number" && Number.isFinite(size) && size > 0) {
      sizes[panel] = Math.max(DOCK_MIN_PX, Math.round(size));
    }
  }
  return sizes;
}

/** Read a persisted layout. Anything unreadable — not JSON, another version,
 *  a malformed tree — yields `fallback`; this never throws. A layout saved
 *  before auto-hide or floating existed (no `autoHide`/`autoHideSize`/
 *  `floating`) reads as one with empty strips and no floats, and fields this
 *  build does not know are ignored. */
export function parse(text: string | null | undefined, fallback: DockLayoutValue): DockLayoutValue {
  if (!text) return fallback;
  try {
    const raw: unknown = JSON.parse(text);
    if (!isRecord(raw) || raw.version !== 1) return fallback;
    const root = parseTree(raw.root, 0);
    const hidden = Array.isArray(raw.hidden)
      ? raw.hidden.filter((panel): panel is string => typeof panel === "string")
      : [];
    const lastPosition: Record<string, DockAnchor> = {};
    if (isRecord(raw.lastPosition)) {
      for (const [panel, anchor] of Object.entries(raw.lastPosition)) {
        const parsed = parseAnchor(anchor);
        if (parsed) lastPosition[panel] = parsed;
      }
    }
    return normalize({
      version: 1,
      root,
      hidden,
      lastPosition,
      autoHide: parseAutoHide(raw.autoHide),
      autoHideSize: parseSizes(raw.autoHideSize),
      floating: parseFloating(raw.floating),
    });
  } catch {
    return fallback;
  }
}

// ── Guide geometry + hit testing ────────────────────────────────────────────

export interface DockRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface DockHitRects {
  /** The whole DockLayout. */
  readonly bounds: DockRect;
  /** The center well. */
  readonly center: DockRect;
  readonly groups: readonly { readonly path: DockPath; readonly rect: DockRect }[];
}

export interface DockGuide {
  readonly target: DropTarget;
  readonly rect: DockRect;
}

export const DOCK_GUIDE_SIZE = 28;
const GUIDE_GAP = 2;
const EDGE_INSET = 6;

function contains(rect: DockRect, x: number, y: number): boolean {
  return (
    x >= rect.left && x < rect.left + rect.width && y >= rect.top && y < rect.top + rect.height
  );
}

function square(cx: number, cy: number): DockRect {
  return {
    left: Math.round(cx - DOCK_GUIDE_SIZE / 2),
    top: Math.round(cy - DOCK_GUIDE_SIZE / 2),
    width: DOCK_GUIDE_SIZE,
    height: DOCK_GUIDE_SIZE,
  };
}

function crossAt(rect: DockRect): Record<DockSide | "center", DockRect> {
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const step = DOCK_GUIDE_SIZE + GUIDE_GAP;
  return {
    center: square(cx, cy),
    left: square(cx - step, cy),
    right: square(cx + step, cy),
    top: square(cx, cy - step),
    bottom: square(cx, cy + step),
  };
}

/** The guide buttons to show for a pointer at (x, y): always the four outer
 *  edges, plus a compass over the hovered group (five zones) or the hovered
 *  center well (four — nothing tabs into the center). */
export function guidesAt(rects: DockHitRects, x: number, y: number): DockGuide[] {
  const { bounds } = rects;
  const mx = bounds.left + bounds.width / 2;
  const my = bounds.top + bounds.height / 2;
  const half = DOCK_GUIDE_SIZE / 2 + EDGE_INSET;
  const guides: DockGuide[] = [
    { target: { kind: "edge", side: "left" }, rect: square(bounds.left + half, my) },
    {
      target: { kind: "edge", side: "right" },
      rect: square(bounds.left + bounds.width - half, my),
    },
    { target: { kind: "edge", side: "top" }, rect: square(mx, bounds.top + half) },
    {
      target: { kind: "edge", side: "bottom" },
      rect: square(mx, bounds.top + bounds.height - half),
    },
  ];
  const group = rects.groups.find((entry) => contains(entry.rect, x, y));
  if (group) {
    const cross = crossAt(group.rect);
    for (const zone of [...SIDES, "center"] as const) {
      guides.push({
        target: { kind: "group", groupPath: group.path, zone },
        rect: cross[zone],
      });
    }
  } else if (contains(rects.center, x, y)) {
    const cross = crossAt(rects.center);
    for (const side of SIDES) {
      guides.push({ target: { kind: "centerEdge", side }, rect: cross[side] });
    }
  }
  return guides;
}

/** The drop target under the pointer, or null when it is over no guide.
 *  Outer-edge guides win where they overlap a compass. */
export function hitTest(rects: DockHitRects, x: number, y: number): DropTarget | null {
  return guidesAt(rects, x, y).find((guide) => contains(guide.rect, x, y))?.target ?? null;
}

function sideStrip(rect: DockRect, side: DockSide, extent: number): DockRect {
  if (side === "left") return { ...rect, width: extent };
  if (side === "right") return { ...rect, left: rect.left + rect.width - extent, width: extent };
  if (side === "top") return { ...rect, height: extent };
  return { ...rect, top: rect.top + rect.height - extent, height: extent };
}

/** The area a drop at `target` would occupy — what the widget tints. */
export function dropRect(rects: DockHitRects, target: DropTarget): DockRect | null {
  if (target.kind === "group") {
    const group = rects.groups.find((entry) => sameArray(entry.path, target.groupPath));
    if (!group) return null;
    if (target.zone === "center") return group.rect;
    const along = SIDE_AXIS[target.zone] === "x" ? group.rect.width : group.rect.height;
    return sideStrip(group.rect, target.zone, along / 2);
  }
  const rect = target.kind === "edge" ? rects.bounds : rects.center;
  const along = SIDE_AXIS[target.side] === "x" ? rect.width : rect.height;
  return sideStrip(rect, target.side, Math.min(DOCK_DEFAULT_PX, along / 2));
}

// ── Invariant check (tests + development assertions) ────────────────────────

/** The list of invariant violations in `value`; empty when it is well formed. */
export function violations(value: DockLayoutValue): string[] {
  const problems: string[] = [];
  let centers = 0;
  const seen = new Set<string>();
  const walk = (node: DockTree, parentAxis: DockAxis | null) => {
    if (node.kind === "center") centers++;
    else if (node.kind === "tabs") {
      if (!node.panels.length) problems.push("empty tab group");
      if (!node.panels.includes(node.active)) problems.push(`active ${node.active} not in group`);
      for (const panel of node.panels) {
        if (seen.has(panel)) problems.push(`panel ${panel} appears twice`);
        seen.add(panel);
      }
    } else {
      if (node.children.length < 2) problems.push("split with fewer than two children");
      if (node.sizes.length !== node.children.length) problems.push("sizes/children mismatch");
      if (node.axis === parentAxis) problems.push("same-axis nested split");
      if (!node.sizes.every((size) => Number.isFinite(size) && size > 0))
        problems.push("non-positive size");
      for (const child of node.children) walk(child, node.axis);
    }
  };
  walk(value.root, null);
  if (centers !== 1) problems.push(`${centers} centers`);
  for (const panel of value.hidden) {
    if (seen.has(panel)) problems.push(`hidden panel ${panel} is in the tree`);
  }
  if (new Set(value.hidden).size !== value.hidden.length) problems.push("duplicate hidden panel");
  const stripped = new Set<string>();
  for (const side of SIDES) {
    for (const panel of value.autoHide[side]) {
      if (seen.has(panel)) problems.push(`auto-hidden panel ${panel} is in the tree`);
      if (stripped.has(panel)) problems.push(`panel ${panel} auto-hidden twice`);
      if (value.hidden.includes(panel)) problems.push(`auto-hidden panel ${panel} is hidden`);
      stripped.add(panel);
    }
  }
  const floated = new Set<string>();
  for (const entry of value.floating) {
    const panel = entry.panel;
    if (seen.has(panel)) problems.push(`floating panel ${panel} is in the tree`);
    if (stripped.has(panel)) problems.push(`floating panel ${panel} is auto-hidden`);
    if (value.hidden.includes(panel)) problems.push(`floating panel ${panel} is hidden`);
    if (floated.has(panel)) problems.push(`panel ${panel} floats twice`);
    if (!(entry.width >= DOCK_MIN_PX && entry.height >= DOCK_MIN_PX))
      problems.push(`floating panel ${panel} is too small`);
    floated.add(panel);
  }
  return problems;
}
