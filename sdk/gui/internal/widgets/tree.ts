// Retained Tree widget (#950).

import { Style } from "../style.ts";
import { flagLog } from "../../../platform/perf-debug.ts";
import type { Rect, WidgetEventResponse, WidgetId } from "../../../platform/renderer/types.ts";
import {
  listNavigationIndex,
  listNavigationKey,
  listPageSize,
  listViewportHeight,
} from "../list-navigation.ts";
import { type ReadSignal, effect, signal, untrack } from "../../../std/signal.ts";
import { detachedRoot } from "../../../std/internal/reactive.ts";
import {
  WINDOW_OVERSCAN,
  WINDOW_ROWS,
  revealTop,
  uniformWindow,
  windowDebug,
  type RowWindow,
} from "../row-window.ts";
import { Box } from "./box.ts";
import { Canvas, canvasPainting } from "./canvas.ts";
import type { PictureCommand } from "../../../platform/drawing/surfaces.ts";
import { EmptyNote } from "./empty-note.ts";
import { Icon, type IconComposite, type IconName } from "./icon.ts";
import { Input } from "./input.ts";
import { Text } from "./text.ts";
import {
  type ContextPressSample,
  type DragSample,
  Widget,
  insets,
  accentColor,
  colorPaint,
  INHERIT_PAINT,
  transparentColor,
  windowColor,
} from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { itemAt, requiredItem } from "../../../std/array.ts";
import { Listeners } from "../listeners.ts";
import { declarePickSource, type OpeningPick } from "../pick-sources.ts";

/** A small on/off button at the end of a row (a layer's lock or eye). */
export interface TreeNodeToggle {
  /** The toggle's id (what `onRowToggle` reports). */
  readonly id: string;
  /** Shown while on. */
  readonly icon: string;
  /** Shown, dimmed, while off; defaults to `icon`. */
  readonly offIcon?: string;
  /** Its tooltip and accessible name. */
  readonly label: string;
  /** Whether it is on. */
  readonly on: boolean;
}

/** A row checkbox's state. */
export type TreeCheck = "on" | "off" | "mixed";

/** A row glyph composed of icons (a folder with an emblem inside or over it),
 *  or an image; icon names as for `TreeNode.icon`. */
export interface TreeNodeGlyph {
  /** The icon underneath. */
  readonly base?: string;
  /** An emblem drawn inside the base. */
  readonly inside?: string;
  /** An emblem drawn over the base's corner. */
  readonly overlay?: string;
  /** An image to draw instead of icons, by URL. */
  readonly img?: string;
}

const glyphIcon = (name: string): IconName => `px-${name.replace(/^px-/, "")}`;

function treeGlyph(glyph: TreeNodeGlyph): IconComposite {
  return {
    ...(glyph.base ? { base: glyphIcon(glyph.base) } : {}),
    ...(glyph.inside ? { inside: glyphIcon(glyph.inside) } : {}),
    ...(glyph.overlay ? { overlay: glyphIcon(glyph.overlay) } : {}),
    ...(glyph.img ? { img: glyph.img } : {}),
  };
}

/** One row of a tree, with its own rows under it (a branch) or none (a leaf). */
export interface TreeNode {
  /** The row's id (what selection and events report). */
  readonly id: string;
  /** The row's text. */
  readonly label: string;
  /** A glyph before the label. */
  readonly icon?: string;
  /** A composed glyph (a folder with an emblem) drawn instead of `icon`. */
  readonly glyph?: TreeNodeGlyph;
  /** A dim count after the label. */
  readonly count?: number;
  /** The rows under this one. Present (even empty) makes it a branch. */
  readonly children?: TreeNode[];
  /** Drawn dimmed (a hidden layer). */
  readonly muted?: boolean;
  /** On/off buttons at the row's end. */
  readonly toggles?: readonly TreeNodeToggle[];
  /** A checkbox before the row's text: checked, unchecked, or partly
   *  checked (a branch whose rows are some on, some off). A click on it, or
   *  Space on the selected row, asks to change it through `onCheck`; the
   *  tree never changes it itself. */
  readonly check?: TreeCheck;
  /** The checkbox is greyed and cannot be changed. */
  readonly checkDisabled?: boolean;
  /** Dim text at the row's end (a size, a state). */
  readonly detail?: string;
  /** The row's tooltip (why its checkbox is greyed, say). */
  readonly tooltip?: string;
  /**
   * A small picture drawn in place of the glyph (a map legend's sample),
   * 22 by 14 pixels, recorded with `recordPicture`.
   *
   * @wren-ts-only Pictures are recorded with recordPicture, a TypeScript-only seam (sdk/gui/canvas-surface.ts).
   */
  readonly legend?: readonly PictureCommand[];
  /** Opt this row out of rename when the tree has `onRename`. */
  readonly renamable?: boolean;
  /** A `sortable` tree cannot drag this row. */
  readonly fixed?: boolean;
  /** Whether a `sortable` drop may land among this row's children (true by default). */
  readonly holds?: boolean;
}

/** What a sortable tree allows (see `sortable`). */
export interface TreeSortOptions {
  /** Rows may be dropped at the top level (true by default). */
  readonly topLevel?: boolean;
}

/** A key pressed while the tree has focus, before its own navigation. */
export interface TreeKey {
  /** The key ("Delete", "F2", "a"…). */
  readonly key: string;
  /**
   * Takes the key: the tree does not act on it.
   *
   * @wren-local
   */
  preventDefault(this: void): void;
}

/** Where a sibling reorder drop lands: under `parent` (null = the top
 *  level) at `index` among that parent's children once every moving row is
 *  taken out. `id` is the row the drag started on; `ids` is the block that
 *  moves with it, in tree order — just `[id]` unless a multi-select tree
 *  dragged a selected row, when it is the selected siblings of that row. */
export interface TreeReorder {
  /** The row the drag started on. */
  readonly id: string;
  /** Every row that moves, in tree order. */
  readonly ids: readonly string[];
  /** The new parent's id; null for the top level. */
  readonly parent: string | null;
  /** The place among that parent's children, once the moving rows are out. */
  readonly index: number;
}

/** A multi-select tree's proposed selection (`multiSelect()`). `values` keeps
 *  the order the rows were picked in: rows already selected stay where they
 *  were and new ones are appended (a range runs from the anchor toward the
 *  focus). `focus` is the row the gesture acted on; `anchor` is where the
 *  next Shift range starts. The tree shows what `values()` says, so an app
 *  that refuses or rewrites a proposal simply writes back something else. */
export interface TreeSelection {
  /** The selected rows, in the order they were picked. */
  readonly values: readonly string[];
  /** The row the gesture acted on. */
  readonly focus: string;
  /** Where the next Shift range starts. */
  readonly anchor: string;
}

/** How a row press asks to change a multi-selection: `toggle` is Ctrl/Cmd,
 *  `range` is Shift. A single-select tree ignores both. */
interface TreePressModifiers {
  readonly toggle: boolean;
  readonly range: boolean;
}

/** The state a branch shows over `children`: "on" when every row with a
 *  checkbox that can be changed (at any depth, leaves only) is on, "off"
 *  when none is, else "mixed". A branch with no such rows is "off". */
export function treeCheckState(children: readonly TreeNode[]): TreeCheck {
  let on = 0;
  let total = 0;
  for (const id of treeCheckLeaves(children)) {
    total++;
    if (id.check === "on") on++;
  }
  if (total === 0 || on === 0) return "off";
  return on === total ? "on" : "mixed";
}

/** The rows with a checkbox that can be changed, at or under `nodes`,
 *  leaves only. */
function treeCheckLeaves(nodes: readonly TreeNode[]): TreeNode[] {
  const out: TreeNode[] = [];
  const visit = (list: readonly TreeNode[]): void => {
    for (const n of list) {
      if (n.checkDisabled) continue;
      if (n.children && n.children.length > 0) visit(n.children);
      else if (n.check !== undefined) out.push(n);
    }
  };
  visit(nodes);
  return out;
}

/** What checking the row `id` (at any depth in `nodes`) sets: the row
 *  itself when it is a leaf, else the rows under it with a checkbox that can
 *  be changed (leaves only); none when there is no such row. A program whose
 *  branches stand for their rows applies `onCheck` to these. */
export function treeCheckTargets(nodes: readonly TreeNode[], id: string): string[] {
  const find = (list: readonly TreeNode[]): TreeNode | null => {
    for (const n of list) {
      if (n.id === id) return n;
      const inner = n.children ? find(n.children) : null;
      if (inner) return inner;
    }
    return null;
  };
  const node = find(nodes);
  if (!node) return [];
  if (!node.children || node.children.length === 0) return [node.id];
  return treeCheckLeaves(node.children).map((n) => n.id);
}

/** The ids of every node with children, at any depth (for a tree opened all the way). */
export function treeBranchIds(nodes: readonly TreeNode[]): string[] {
  const result: string[] = [];
  for (const node of nodes) {
    if (!node.children) continue;
    result.push(node.id, ...treeBranchIds(node.children));
  }
  return result;
}

type TreeDropTarget = string | null | undefined;
type TreeInsertion = { row: string; edge: "before" | "after" } & TreeReorder;
/** `localStorage["yore.tree.selectDebug"]="1"` traces a selection from the
 *  app's values through the rows to the renderer's write (`[tree-select]`). */
export const TREE_SELECT_DEBUG = "yore.tree.selectDebug";
const dbg = (...values: unknown[]) => {
  flagLog(TREE_SELECT_DEBUG, "tree-select", ...values);
};
const NO_KEY_MODIFIERS = { shift: false, alt: false, ctrl: false, meta: false } as const;
type KeyNavigationSample = Parameters<typeof listNavigationKey>[0];
/** One row the tree shows (its branch open all the way up), in order. */
interface FlatRow {
  readonly node: TreeNode;
  readonly depth: number;
  readonly open: boolean;
}
// A row: 16px text or glyph and 3px padding above and below, until a
// realized row reports its own height.
const ROW_ESTIMATE = 22;
/** A right-click on a row (or on the tree's empty area: "root"), and where. */
export interface TreeContext {
  /** What was clicked: a branch, a leaf, or the empty area. */
  readonly kind: "branch" | "leaf" | "root";
  /** The row's id ("" for the empty area). */
  readonly id: string;
  /** The pointer's x on the page. */
  readonly x: number;
  /** The pointer's y on the page. */
  readonly y: number;
}

interface TreeRowActions {
  select(id: string, modifiers: TreePressModifiers): WidgetEventResponse;
  toggle(id: string): WidgetEventResponse | undefined;
  context(id: string, event: ContextPressSample): WidgetEventResponse;
  drag(id: string, event: DragSample): WidgetEventResponse | undefined;
  activate(id: string, modifiers: TreePressModifiers): WidgetEventResponse | undefined;
  rowToggle(id: string, toggle: string, on: boolean): WidgetEventResponse;
  check(id: string): WidgetEventResponse;
}

const CHECK_GLYPHS: Record<TreeCheck, string> = {
  on: "checkbox-on",
  off: "checkbox",
  mixed: "checkbox-mixed",
};

class TreeRow extends Widget {
  readonly #twisty = new Icon("").w(14).h(14).flexNone().opacity(0.7);
  readonly #nodeIcon = new Icon(null, { box: 16, icon: 16, inside: 8 })
    .inheritForeground()
    .w(16)
    .h(16)
    .flexNone();
  readonly #label = new Text().style("inline").grow().minW(0).ellipsis();
  readonly #count = widgetKernel(
    new Text().style("inline").opacity(0.55).size(12).tabularNums().flexNone(),
  ).layout({ margin: insets(0, 0, 0, 2) });
  readonly #check = new Icon("").w(16).h(16).flexNone().hidden();
  readonly #detail = new Text().style("inline").opacity(0.6).tabularNums().flexNone().hidden();
  #legend: Canvas | null = null;
  #legendPicture: readonly PictureCommand[] | null = null;
  readonly #tools = new Box().flexRow().gap(2).flexNone().hidden();
  readonly #selected = signal(false);
  #toolsKey = "";
  #ring = false;
  #drop: boolean | "before" | "after" = false;
  #rename: Input | null = null;
  #node: TreeNode;

  constructor(
    node: TreeNode,
    private readonly actions: TreeRowActions,
  ) {
    super("box");
    this.#node = node;
    this.flexRow()
      .gap(4)
      .padY(3)
      .padR(4)
      .cursor("pointer")
      .paintState("hover", new Style().background(accentColor(0.08)))
      .bindSelected(this.#selected)
      .paintState("selected", new Style().background(accentColor(0.22)))
      // One press handler: a consumed press stops the widget's other handlers,
      // so the second click of a double-click is routed here.
      .onClick((event) => {
        const modifiers = {
          toggle: event.modifiers.ctrl || event.modifiers.meta,
          range: event.modifiers.shift,
        };
        if (event.clickCount === 2) {
          const activated = this.actions.activate(this.#node.id, modifiers);
          if (activated) return activated;
        }
        return this.actions.select(this.#node.id, modifiers);
      })
      .onContextPressEvent((event) => this.actions.context(this.#node.id, event))
      .onDrag((event) => this.actions.drag(this.#node.id, event));
    // Buttons inside a draggable row opt out of the drag: its pointer capture
    // would retarget their click to the row.
    this.#twisty
      .hover(new Style().opacity(1))
      .noDrag()
      .onClick(() => this.actions.toggle(this.#node.id));
    // The box's own click changes the check and never selects the row.
    this.#check.noDrag().onClick(() => this.actions.check(this.#node.id));
    this.children([
      this.#twisty,
      this.#check,
      this.#nodeIcon,
      this.#label,
      this.#count,
      this.#detail,
      this.#tools,
    ]);
  }

  get nodeId(): string {
    return this.#node.id;
  }

  update(node: TreeNode, depth: number, expanded: boolean, selected: boolean, dnd: boolean): void {
    this.#node = node;
    const branch = node.children !== undefined;
    this.padL(4 + depth * 12)
      .semantics({
        role: "treeitem",
        label: node.label,
        expanded: branch ? expanded : undefined,
      })
      .interactions({ drag: dnd });
    if (this.#selected.get() !== selected) dbg("row", node.id, "selected ->", selected);
    this.#selected.set(selected);
    widgetKernel(
      this.#twisty.name(branch ? (expanded ? "chevron-down" : "chevron-right") : ""),
    ).semantics({ label: branch ? (expanded ? "Collapse" : "Expand") : undefined });
    this.#nodeIcon
      .spec(
        node.glyph ? treeGlyph(node.glyph) : node.icon === undefined ? null : glyphIcon(node.icon),
      )
      .hidden(node.icon === undefined && node.glyph === undefined)
      .opacity(node.muted ? 0.45 : 1);
    this.#label
      .text(node.label || "")
      .weight(400)
      .opacity(node.muted ? 0.55 : 1);
    this.#count
      .text(node.count === undefined ? "" : `(${String(node.count)})`)
      .hidden(node.count === undefined);
    const check = node.check;
    widgetKernel(
      this.#check
        .name(check ? CHECK_GLYPHS[check] : "")
        .hidden(check === undefined)
        .opacity(node.checkDisabled ? 0.4 : 0.9)
        .cursor(node.checkDisabled ? "default" : "pointer"),
    ).semantics(
      check
        ? {
            role: "checkbox",
            label: node.label,
            checked: check === "on",
            valueText: check === "mixed" ? "partly checked" : undefined,
            disabled: node.checkDisabled === true,
          }
        : {},
    );
    this.#detail.text(node.detail ?? "").hidden(!node.detail);
    this.#updateLegend(node.legend ?? null, node.muted === true);
    this.tooltip(node.tooltip ?? "");
    this.#updateTools(node.toggles ?? []);
  }

  /** The legend picture in place of the glyph: made on first need, drawn
   *  again only when the picture itself changes. */
  #updateLegend(picture: readonly PictureCommand[] | null, dim: boolean): void {
    if (picture === null) {
      this.#legend?.hidden();
      return;
    }
    if (!this.#legend) {
      this.#legend = new Canvas().w(22).h(14).flexNone();
      this.insert(this.#legend, this.childNodes.indexOf(this.#label));
    }
    this.#legend.hidden(false).opacity(dim ? 0.45 : 1);
    if (picture === this.#legendPicture) return;
    this.#legendPicture = picture;
    canvasPainting(this.#legend).picture(picture);
  }

  #updateTools(toggles: readonly TreeNodeToggle[]): void {
    const key = toggles
      .map((t) => `${t.id}\0${t.icon}\0${String(t.offIcon)}\0${t.label}\0${String(t.on)}`)
      .join("\n");
    if (key === this.#toolsKey) return;
    this.#toolsKey = key;
    while (this.#tools.childNodes.length) requiredItem(this.#tools.childNodes, 0).dispose();
    this.#tools.hidden(toggles.length === 0).children(
      toggles.map((toggle) =>
        widgetKernel(
          new Icon(toggle.on ? toggle.icon : (toggle.offIcon ?? toggle.icon))
            .w(16)
            .h(16)
            .flexNone()
            .opacity(toggle.on ? 0.9 : 0.3)
            .hover(new Style().opacity(1))
            .tooltip(toggle.label),
        )
          .semantics({ role: "button", label: toggle.label, pressed: toggle.on })
          .noDrag()
          .onClick(() => this.actions.rowToggle(this.#node.id, toggle.id, !toggle.on)),
      ),
    );
  }

  get renaming(): boolean {
    return this.#rename !== null;
  }

  /** Swap the label for a text field (the IconGridLabel recipe). `finish`
   *  receives the trimmed text on commit, or null when cancelled/unchanged.
   *  `refocus` is true for Enter and Escape; a click-away blur leaves focus
   *  where the user put it. */
  beginRename(finish: (next: string | null, refocus: boolean) => void): void {
    if (this.#rename || this.lifecycle === "disposed") return;
    const original = this.#node.label;
    const index = this.childNodes.indexOf(this.#label);
    if (index < 0) return;
    const input = widgetKernel(new Input({ bare: true }).value(original).font("inherit"))
      .paint({ foreground: INHERIT_PAINT })
      .background(windowColor())
      .border(transparentColor(), 0)
      .outline(accentColor(), 1, 0)
      .padding(0)
      .margin(0)
      .grow()
      .minW(0)
      .ariaLabel("Name");
    this.#rename = input;
    this.remove(this.#label);
    this.insert(input, index);
    let done = false;
    const end = (commit: boolean, refocus: boolean) => {
      if (done) return;
      done = true;
      const next = input.getValue().trim();
      this.#rename = null;
      if (input.parent === this) this.remove(input);
      input.dispose();
      if (this.lifecycle !== "disposed") this.insert(this.#label, index);
      finish(commit && next && next !== original ? next : null, refocus);
    };
    input
      .onEnter(() => {
        end(true, true);
      })
      .onEscape(() => {
        end(false, true);
      })
      .onBlurValue(() => {
        end(true, false);
      });
    input.focus().setTextSelection({ start: 0, end: original.length });
  }

  /** The focus ring of a multi-select tree's focus row (the tree itself
   *  draws none then: the row is the indicator). */
  ring(on: boolean): void {
    if (on === this.#ring) return;
    this.#ring = on;
    this.#repaint();
  }

  dropTarget(value: boolean | "before" | "after"): void {
    if (value === this.#drop) return;
    this.#drop = value;
    this.#repaint();
  }

  /** Ring and drop feedback share the row's outline/shadow paint; a drop
   *  target's solid outline wins over the ring while it shows. */
  #repaint(): void {
    const value = this.#drop;
    this.paint({
      outline:
        value === true ? { width: 1, color: colorPaint(accentColor(0.85)), offset: -1 } : undefined,
      // The focus row wears the focus ring while the tree's focus came by
      // keyboard (`focus-ring.ts`).
      focusMark: this.#ring,
      // An insertion line on the edge the drop lands against, drawn inside
      // the row so nothing shifts.
      shadow:
        value === "before" || value === "after"
          ? {
              color: colorPaint(accentColor(0.9)),
              offsetX: 0,
              offsetY: value === "before" ? 2 : -2,
              blur: 0,
              spread: 0,
              inset: true,
            }
          : undefined,
    });
  }
}

function hasChecks(nodes: readonly TreeNode[]): boolean {
  return nodes.some((node) => node.check !== undefined || hasChecks(node.children ?? []));
}

/** The keys a focused tree acts on itself: the roving keys, F2 (rename),
 *  and Enter (open) — Space (toggle) instead in a multi-select tree, which
 *  leaves Enter to the app. Every other plain key reaches the window's
 *  commands (Viewer's `+` and `-`). */
function treeKeys(multi: boolean, checks = false): readonly string[] {
  return [
    // Space changes the selected row's checkbox in a tree that has them.
    ...(checks && !multi ? [" "] : []),
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Home",
    "End",
    "PageUp",
    "PageDown",
    "F2",
    multi ? " " : "Enter",
  ];
}

/**
 * A tree of rows: branches open and close, one row (or, with
 * `multiSelect`, several) is selected, and the keyboard walks the visible
 * rows. Rows are `TreeNode` values; the selection and what is open are the
 * program's, shown with `value`/`values` and `expanded`. Past 400 rows
 * shown, only the rows near the view exist, so a printed long tree shows
 * only them.
 *
 * @example
 * ```wren
 * import "gui/lists" for Tree
 * var tree = Tree.new()
 * tree.nodes([
 *   {"id": "docs", "label": "Documents", "children": [
 *     {"id": "a", "label": "a.txt"},
 *   ]},
 * ])
 * tree.onSelect {|e| System.print(e.id) }
 * ```
 *
 * @wren-control icon=tree-view size=180x200 min=40x40 event=Select
 * @wren-category Lists
 */
export class Tree extends Widget {
  #nodes: readonly TreeNode[] = [];
  #expanded = new Set<string>();
  /** The selected row; in multi-select mode, the focus row (the cursor the
   *  keys move and the ring marks) — the selection is `#values` then. */
  #selected: string | null = null;
  #multi = false;
  /** The selection last ESTABLISHED — by the app through `value()`/`values()`
   *  or by a user gesture — as opposed to `#selected`, which a visibility
   *  repair may move to an ancestor. A programmatic selection is revealed
   *  only when it differs from this, so a refresh that re-pushes the same
   *  value never re-opens a branch the user closed. */
  #established: string | null = null;
  /** A selection still to reveal: its node has not arrived yet, or the tree
   *  is not laid out (a hidden tab), so it could not be scrolled in. */
  #pendingReveal: string | null = null;
  /** Inside `#revealPending`'s `onToggle` reports. */
  #revealing = false;
  #values: readonly string[] = [];
  #valueSet: ReadonlySet<string> = new Set();
  #anchor: string | null = null;
  #focused = false;
  /** The last proposal reported, until the app's answer arrives through
   *  `values()`: an answer that matches it keeps the focus where the gesture
   *  put it (a Ctrl-click that deselects the focus row). */
  #proposed: readonly string[] | null = null;
  #dndEnabled = false;
  #reorder: ((move: TreeReorder) => boolean) | null = null;
  #dragId: string | null = null;
  #dragIds: readonly string[] = [];
  /** A multi-select drag that started on an unselected row selects that row
   *  once the pointer really moves (not on press: a Ctrl-click must still
   *  toggle). */
  #dragSelects = false;
  /** Row widgets by node id. Every row shown, plus rows under a branch that
   *  closed (kept for when it opens again); a windowed tree keeps only the
   *  realized ones. */
  #rows = new Map<string, TreeRow>();
  /** The rows shown, in order (every open branch's children), and where
   *  each id is among them. The keys walk this, not the widgets. */
  #flat: readonly FlatRow[] = [];
  #flatIndex = new Map<string, number>();
  /** The row widgets in the tree now: every row, or (windowed) the rows
   *  `#shown.start` up to `#shown.end`. */
  #realized: TreeRow[] = [];
  // Windowing: past WINDOW_ROWS rows shown, the tree holds a spacer, the
  // rows near the view and a spacer. Rows are one line high.
  #windowed = false;
  #shown: RowWindow = { start: 0, end: 0 };
  #scrollTop = 0;
  #scrollLeft = 0;
  #viewportHeight = 0;
  #rowHeight = ROW_ESTIMATE;
  #spacers: readonly [Box, Box] | null = null;
  #watchedScrollers = new WeakSet<Widget>();
  #remeasure: ReturnType<typeof setTimeout> | undefined;
  readonly #selectCallbacks = new Listeners<(id: string, kind: "branch" | "leaf") => void>();
  readonly #toggleCallbacks = new Listeners<(id: string, expanded: boolean) => void>();
  readonly #contextCallbacks = new Listeners<(detail: TreeContext) => void>();
  readonly #moveCallbacks = new Listeners<
    (sourceId: string, targetId: string | null, ids: readonly string[]) => void
  >();
  readonly #keyCallbacks = new Listeners<(key: TreeKey) => void>();
  readonly #renameCallbacks = new Listeners<(id: string, name: string) => void>();
  readonly #activateCallbacks = new Listeners<(id: string) => void>();
  /** The layouts that follow this tree's picks (`declarePickSource`). */
  readonly #pickListeners = new Listeners<(pick: OpeningPick) => void>();
  readonly #rowToggleCallbacks = new Listeners<(id: string, toggle: string, on: boolean) => void>();
  readonly #checkCallbacks = new Listeners<(id: string, on: boolean) => void>();
  #hasChecks = false;
  readonly #reorderCallbacks = new Listeners<(move: TreeReorder) => void>();
  readonly #selectionCallbacks = new Listeners<(selection: TreeSelection) => void>();

  readonly #empty = signal(true);
  /** "No items" while it has no rows. */
  readonly #emptyNote = new EmptyNote(
    () => this.#empty.get(),
    (note) => this.relative().child(note),
  );

  /** An empty tree. */
  constructor() {
    super("tree", "scroll-region");
    declarePickSource(this, (listener) => {
      this.#pickListeners.add(listener);
    });
    this.scroll()
      .thinScrollbar()
      .uiFont()
      .size(16)
      .noSelect()
      .semantics({ role: "tree", focusable: true })
      // One Tab stop for the whole tree; arrows move the selection inside it.
      .focusStop()
      // The desktop's focus ring, inside the edge so scrolling does not
      // clip it, instead of the browser's own outline.
      .paintState("focus", new Style().focusRing())
      .onContextPressEvent((event) => {
        for (const callback of this.#contextCallbacks.values()) {
          callback({ kind: "root", id: "", x: event.clientX, y: event.clientY });
        }
        return { type: "prevent-default" };
      })
      .onKeyEvent((event) => {
        if (event.kind !== "down") return;
        // A row's rename field owns its keys (Enter/Escape it consumes).
        if (this.#renaming()) return;
        let prevented = false;
        const wasPrevented = () => prevented;
        const sample: TreeKey = { key: event.key, preventDefault: () => void (prevented = true) };
        for (const callback of this.#keyCallbacks.values()) callback(sample);
        // The app acted on the key (Delete removes the selected row): it stops
        // here, so a window command on the same plain chord does not act too.
        if (wasPrevented()) return { type: "consume" };
        if (event.composing) return;
        const { shift, alt, ctrl, meta } = event.modifiers;
        if (event.key === "F2" && !shift && !alt && !ctrl && !meta && this.#selected !== null)
          return this.beginRename(this.#selected) ? { type: "consume" } : undefined;
        if (this.#multi && this.#navigateMulti(event)) return { type: "consume" };
        if (!this.#multi && event.key === " " && !shift && !alt && !ctrl && !meta) {
          const node = this.#selected === null ? null : this.#find(this.#selected);
          if (node?.check !== undefined) {
            this.#requestCheck(node.id);
            return { type: "consume" };
          }
        }
        return this.#navigate(event) ? { type: "consume" } : undefined;
      })
      .localKeys(treeKeys(false))
      .onFocusEvent((event) => {
        if (event.id !== this.id) return;
        this.#focused = event.focused;
        this.#paintRing();
      })
      // A reveal asked for while the tree was hidden (a tab not in front)
      // finishes when it is laid out. Resize events bubble; only the
      // tree's own counts, and registering is what makes the renderer watch.
      .onResize(({ id, height }) => {
        if (id !== this.id) return;
        if (height !== this.#viewportHeight) {
          this.#viewportHeight = Math.max(0, height);
          if (this.#windowed) this.#renderWindow();
        }
        if (height > 0 && this.#pendingReveal !== null) this.#revealPending();
      })
      .onScrollEvent((event) => {
        if (event.id !== this.id) return;
        this.#scrollLeft = event.left;
        // Tracked at every size: a tree that grows past the threshold while
        // scrolled must window around where it is, not from the top.
        if (event.top === this.#scrollTop) return;
        this.#scrollTop = Math.max(0, event.top);
        if (this.#windowed) this.#renderWindow();
      });
    this.own(() => {
      clearTimeout(this.#remeasure);
      for (const row of this.#rows.values()) row.dispose();
      this.#rows.clear();
    });
  }

  /**
   * The note shown while it has no items ("" shows none).
   *
   * @wren-design label=Empty_Text
   * @wren-default "No items"
   */
  empty(text: string): this {
    this.#emptyNote.set(text);
    return this;
  }

  /** The note shown while it has no items. */
  getEmpty(): string {
    return this.#emptyNote.get();
  }

  /** Follows a signal of the note shown while it has no items (see `empty`). */
  bindEmpty(text: ReadSignal<string>): this {
    return this.own(effect(() => this.empty(text.get())));
  }

  /** The top-level rows (each with its own `children`). */
  nodes(value: readonly TreeNode[]): this {
    this.#nodes = value;
    const checks = hasChecks(value);
    if (checks !== this.#hasChecks) {
      this.#hasChecks = checks;
      this.localKeys(treeKeys(this.#multi, checks));
    }
    this.#render();
    // A selection named before its node arrived (a path set at construction).
    if (this.#pendingReveal !== null) this.#revealPending();
    return this;
  }

  /**
   * The tree's nodes (`nodes`).
   *
   * @wren-after-release Reading the nodes back comes to Wren after the release: the node record a program gives cannot yet also be returned as a value.
   */
  getNodes(): readonly TreeNode[] {
    return this.#nodes;
  }

  /** The branches that are open (and no others). */
  expanded(value: readonly string[]): this {
    this.#expanded = new Set(value);
    this.#render();
    this.#keepSelectionVisible();
    return this;
  }

  /** The ids of the open branches (`expanded`). */
  getExpanded(): string[] {
    return [...this.#expanded];
  }

  /** The selected row. A value that differs from the selection last
   *  established (by the app or a click/key) is REVEALED: its collapsed
   *  ancestors open — each reported through `onToggle`, like a twisty — and
   *  the row scrolls into view if it is not already, now or once the tree is
   *  laid out and the node exists. Re-pushing the same value (a refresh, or
   *  the app echoing a click) reveals nothing, so it never re-opens a branch
   *  the user closed. Never takes focus. */
  value(value: string | null): this {
    const changed = value !== this.#established;
    this.#established = value;
    this.#selected = value;
    this.#render();
    if (changed) {
      this.#pendingReveal = value;
      if (value !== null) this.#revealPending();
    }
    // A refresh names the open row after expanded(), and that row may sit
    // under a branch the refresh just closed. Anchor the keyboard there
    // without reporting a selection.
    this.#keepSelectionVisible();
    return this;
  }

  /** The selected row's id (the focus row in a multi-select tree), or null. */
  getValue(): string | null {
    return this.#selected;
  }

  /** The selection set by a click or a key: established, never revealed
   *  (the row is on screen, and the gesture scrolls it itself). */
  #setSelected(id: string): void {
    this.#established = id;
    this.#pendingReveal = null;
    this.#selected = id;
    this.#render();
    this.#keepSelectionVisible();
  }

  /** Opt in to multi-select (single-select is the default). The selection is
   *  the app's: show it with `values()`/`bindValues()` and take proposals from
   *  `onSelectionChange` — a click selects one row, Ctrl/Cmd-click toggles
   *  one, Shift-click selects the visible range from the anchor (Ctrl/Cmd +
   *  Shift adds it); Shift+arrows/Home/End/PageUp/PageDown extend the range,
   *  Ctrl/Cmd+arrows move the focus row alone, Space toggles it. `onSelect`
   *  is not reported, and Enter is left to `onKeys` and the window. A
   *  sortable drag of a selected row moves its selected siblings with it; a
   *  `dnd()` drop onto a branch moves every selected row (see `onMove`).
   *  Dragging a row that is not selected selects it first, and it moves
   *  alone. */
  multiSelect(): this {
    this.#multi = true;
    this.localKeys(treeKeys(true));
    // The focus row carries the ring; the tree's own would double it.
    this.semantics({ multiselectable: true }).paintState("focus", new Style().focusRing("none"));
    this.#render();
    return this;
  }

  /** The multi-selection to show (ids that are not in the tree are ignored).
   *  When it changes from outside the tree — the app selected something
   *  itself — and no longer holds the focus row, the focus and anchor move
   *  to its last id so the next key continues from there, and that row is
   *  revealed as `value()` reveals one. The app answering a proposal (a
   *  click, a key) reveals nothing. */
  values(ids: readonly string[]): this {
    dbg("values()", ids.join(","));
    const proposed = this.#proposed;
    this.#proposed = null;
    const same = ids.length === this.#values.length && ids.every((id, i) => id === this.#values[i]);
    if (same) return this;
    this.#values = ids;
    this.#valueSet = new Set(ids);
    const answered =
      proposed !== null &&
      proposed.length === ids.length &&
      proposed.every((id) => this.#valueSet.has(id));
    const last = ids.at(-1);
    let reveal = false;
    if (!answered && last !== undefined && !this.#valueSet.has(this.#selected ?? "")) {
      this.#selected = last;
      this.#anchor = last;
      reveal = last !== this.#established;
      this.#established = last;
    }
    this.#render();
    if (reveal) {
      this.#pendingReveal = last ?? null;
      this.#revealPending();
    }
    this.#keepSelectionVisible();
    return this;
  }

  /** The multi-selection shown, in picking order (`values`). */
  getValues(): readonly string[] {
    return this.#values;
  }

  /** Shows a signal's ids as the selection (see `values`). */
  bindValues(source: ReadSignal<readonly string[]>): this {
    return this.own(
      effect(() => {
        // Tracks the source only: what `values()` reads while it renders
        // must not re-run this effect.
        dbg("bound values fired", source.get().join(","));
        untrack(() => this.values(source.get()));
      }),
    );
  }

  /**
   * A multi-select tree's proposed selection (a click or key): show it with `values`.
   *
   * @wren-design
   */
  onSelectionChange(callback: (selection: TreeSelection) => void): this {
    this.#selectionCallbacks.add(callback);
    return this;
  }

  /** Lets rows be dragged INTO a branch (reported by `onMove`). */
  dnd(): this {
    this.#dndEnabled = true;
    this.#render();
    return this;
  }

  /** Opens one branch. */
  expand(id: string): this {
    if (this.#expanded.has(id)) return this;
    this.#expanded.add(id);
    this.#render();
    return this;
  }

  /**
   * A row was selected (single-select): its id, and whether it is a branch.
   *
   * @wren-design
   */
  onSelect(callback: (id: string, kind: "branch" | "leaf") => void): this {
    this.#selectCallbacks.add(callback);
    return this;
  }

  /**
   * A branch was opened or closed.
   *
   * @wren-design
   */
  onToggle(callback: (id: string, expanded: boolean) => void): this {
    this.#toggleCallbacks.add(callback);
    return this;
  }

  /**
   * A row, or the empty area, was right-clicked.
   *
   * @wren-design
   */
  onContext(callback: (detail: TreeContext) => void): this {
    this.#contextCallbacks.add(callback);
    return this;
  }

  /** A `dnd()` drop INTO a branch (`targetId`; null = the tree's top level).
   *  `sourceId` is the row the drag started on; `ids` is everything that
   *  moves, in tree order — `[sourceId]`, unless a `multiSelect()` tree
   *  dragged a selected row, when it is every selected row except those
   *  inside another selected row (they travel with their parent). One drop
   *  is one call. */
  onMove(
    callback: (sourceId: string, targetId: string | null, ids: readonly string[]) => void,
  ): this {
    this.#moveCallbacks.add(callback);
    return this;
  }

  /** Runs for each key pressed while the tree has focus, before its own
   *  navigation; `preventDefault()` takes the key. */
  onKeys(callback: (key: TreeKey) => void): this {
    this.#keyCallbacks.add(callback);
    return this;
  }

  /** A row was opened: a double-click, or Enter on the selected row (after
   *  the click Enter already stands for). Registering this takes the
   *  double-click from inline rename, which F2 and `beginRename` still
   *  start — a tree whose rows open something (a project explorer) wants
   *  the double-click for that. */
  onActivate(callback: (id: string) => void): this {
    this.#activateCallbacks.add(callback);
    return this;
  }

  /** Enable inline rename: F2 on the selected row or a double-click swaps
   *  its label for a text field. Enter or leaving the field reports the
   *  trimmed name (only when it changed); Escape cancels. The report is a
   *  REQUEST — the row shows the node's label until `nodes()` says
   *  otherwise, so a rejected name simply stays the old one. */
  onRename(callback: (id: string, name: string) => void): this {
    this.#renameCallbacks.add(callback);
    return this;
  }

  /** Start renaming a row (a menu's Rename). False when rename is not
   *  enabled, the row is not on screen, or the node opts out. */
  beginRename(id: string): boolean {
    if (!this.#renameCallbacks.size || this.#renaming()) return false;
    const node = this.#find(id);
    if (!node || node.renamable === false || !this.#flatIndex.has(id)) return false;
    // Reveal first: a windowed tree realizes the row as it scrolls to it.
    this.#reveal(id);
    const row = this.#rows.get(id);
    if (!row || !this.#realized.includes(row)) return false;
    row.beginRename((name, refocus) => {
      // Enter and Escape return the keys to the tree. A click-away blur must
      // not: the control the user clicked already holds focus.
      if (refocus && row.lifecycle !== "disposed" && this.lifecycle !== "disposed") this.focus();
      if (name === null) return;
      for (const callback of this.#renameCallbacks.values()) callback(id, name);
    });
    return true;
  }

  /** A row's checkbox was pressed, or Space on the selected row: `on` is
   *  the state it asks for (a partly checked row asks for on). The tree does
   *  not change the box; give it the new `check` through `nodes`. */
  onCheck(callback: (id: string, on: boolean) => void): this {
    this.#checkCallbacks.add(callback);
    return this;
  }

  #requestCheck(id: string): void {
    const node = this.#find(id);
    if (!node || node.check === undefined || node.checkDisabled) return;
    for (const callback of this.#checkCallbacks.values()) callback(id, node.check !== "on");
  }

  /** A row toggle was pressed: `on` is the state it asks for. */
  onRowToggle(callback: (id: string, toggle: string, on: boolean) => void): this {
    this.#rowToggleCallbacks.add(callback);
    return this;
  }

  /** Enable drag-to-reorder among siblings: the drop line sits between rows
   *  (the lower half of an open branch lands as its first child). A row
   *  marked `fixed` does not move; a drop lands only among the children of a
   *  row that `holds` (every row, unless it says otherwise), or at the top
   *  level when `topLevel` allows. Distinct from `dnd()`, which drops INTO
   *  branches and reports through `onMove`. */
  sortable(options: TreeSortOptions = {}): this {
    const topLevel = options.topLevel ?? true;
    this.#reorder = (move) =>
      !move.ids.some((id) => this.#find(id)?.fixed) &&
      (move.parent === null ? topLevel : this.#find(move.parent)?.holds !== false);
    this.#render();
    return this;
  }

  /**
   * A `sortable` drag landed: the rows, their new parent and place.
   *
   * @wren-design
   */
  onReorder(callback: (move: TreeReorder) => void): this {
    this.#reorderCallbacks.add(callback);
    return this;
  }

  #renaming(): boolean {
    for (const row of this.#rows.values()) if (row.renaming) return true;
    return false;
  }

  #render(): void {
    const known = new Set<string>();
    const flat: FlatRow[] = [];
    const visit = (nodes: readonly TreeNode[], depth: number, shown: boolean): void => {
      for (const node of nodes) {
        if (known.has(node.id)) throw new Error(`duplicate tree node id: ${node.id}`);
        known.add(node.id);
        const open = node.children !== undefined && this.#expanded.has(node.id);
        if (shown) flat.push({ node, depth, open });
        if (node.children) visit(node.children, depth + 1, shown && open);
      }
    };
    visit(this.#nodes, 0, true);
    this.#flat = flat;
    this.#flatIndex = new Map(flat.map((row, index) => [row.node.id, index]));
    this.#windowed = flat.length > WINDOW_ROWS;
    this.#empty.set(flat.length === 0);
    this.#realize(this.#window());
    for (const [id, row] of this.#rows) {
      if (known.has(id)) continue;
      row.dispose();
      this.#rows.delete(id);
    }
  }

  /** The rows to realize: all, or (windowed) the ones near the view. */
  #window(): RowWindow {
    const count = this.#flat.length;
    if (!this.#windowed) return { start: 0, end: count };
    const band = this.#band();
    if (band) return uniformWindow(count, band.top, band.height, this.#rowHeight);
    const max = Math.max(0, count * this.#rowHeight - this.#viewportHeight);
    this.#scrollTop = Math.min(this.#scrollTop, max);
    return uniformWindow(count, this.#scrollTop, this.#viewportHeight, this.#rowHeight);
  }

  /** A scroll or resize of a windowed tree: realize the rows that now show. */
  #renderWindow(): void {
    if (!this.#windowed) return;
    const range = this.#window();
    if (range.start === this.#shown.start && range.end === this.#shown.end) return;
    this.#realize(range);
  }

  /** Puts the rows `range` of `#flat` in the tree (between spacers when
   *  windowed). A windowed tree disposes the rows it no longer shows. */
  #realize(range: RowWindow): void {
    if (this.#windowed && (range.start !== this.#shown.start || range.end !== this.#shown.end))
      windowDebug("Tree", "rows", range.start, range.end, "of", this.#flat.length);
    this.#shown = range;
    const rows: TreeRow[] = [];
    // Rows own their bindings. Built under the caller's owner (an app that
    // drives `nodes()` from an effect), a re-run of that effect would dispose
    // every row's `selected` binding and freeze the highlight.
    detachedRoot(() => {
      for (let index = range.start; index < range.end; index++)
        rows.push(this.#rowFor(requiredItem(this.#flat, index)));
    });
    this.#realized = rows;
    if (this.#windowed) {
      const spacers = (this.#spacers ??= [new Box().flexNone(), new Box().flexNone()]);
      spacers[0].h(range.start * this.#rowHeight);
      spacers[1].h((this.#flat.length - range.end) * this.#rowHeight);
      this.replaceChildren([spacers[0], ...rows, spacers[1], ...this.#emptyNote.children]);
      // Only the window's rows are kept, and one being renamed.
      const kept = new Set(rows);
      for (const [id, row] of this.#rows) {
        if (kept.has(row) || row.renaming) continue;
        row.dispose();
        this.#rows.delete(id);
      }
    } else {
      this.replaceChildren([...rows, ...this.#emptyNote.children]);
      for (const spacer of this.#spacers ?? []) spacer.dispose();
      this.#spacers = null;
    }
  }

  /** The widget for a shown row, made on first need, updated to `entry`. */
  #rowFor(entry: FlatRow): TreeRow {
    const { node, depth, open } = entry;
    let row = this.#rows.get(node.id);
    if (!row) {
      row = new TreeRow(node, {
        // The press is consumed, so the browser will not focus the tree;
        // a click puts the keys here (SelectList's rule) so the arrows
        // that follow walk the tree instead of reaching the window.
        select: (id, modifiers) => {
          this.focus();
          return this.#multi ? this.#pressMulti(id, modifiers) : this.#selectRow(id);
        },
        toggle: (id) => this.#toggleTwisty(id),
        context: (id, event) => this.#contextRow(id, event),
        drag: (id, event) => this.#dragRow(id, event),
        // A modified double-click is two selection gestures, not a rename.
        // With onActivate the double-click opens the row instead (rename
        // stays on F2 and beginRename).
        activate: (id, modifiers) => {
          if (this.#multi && (modifiers.toggle || modifiers.range)) return undefined;
          if (this.#activateCallbacks.size) {
            for (const callback of this.#activateCallbacks.values()) callback(id);
            this.#opened(id, "activate");
            return { type: "consume" };
          }
          return this.beginRename(id) ? { type: "consume" } : undefined;
        },
        rowToggle: (id, toggle, on) => {
          for (const callback of this.#rowToggleCallbacks.values()) callback(id, toggle, on);
          return { type: "consume" };
        },
        check: (id) => {
          this.#requestCheck(id);
          return { type: "consume" };
        },
      });
      if (this.#windowed) {
        const made = row;
        made.onResize(({ id, height }) => {
          if (id === made.id && height > 0 && this.#windowed) this.#adoptRowHeight(height);
        });
      }
      this.#rows.set(node.id, row);
    }
    row.update(
      node,
      depth,
      open,
      this.#multi ? this.#valueSet.has(node.id) : node.id === this.#selected,
      this.#dndEnabled || this.#reorder !== null,
    );
    row.ring(this.#ringOn(node.id));
    return row;
  }

  /** A realized row's height, once laid out: spacers and the window follow
   *  it on the next turn. */
  #adoptRowHeight(height: number): void {
    if (Math.abs(height - this.#rowHeight) < 0.5) return;
    this.#rowHeight = height;
    if (this.#remeasure !== undefined) return;
    this.#remeasure = setTimeout(() => {
      this.#remeasure = undefined;
      if (!this.#windowed || this.lifecycle === "disposed") return;
      windowDebug("Tree", "row height", this.#rowHeight);
      this.#realize(this.#window());
    }, 0);
  }

  /** The nearest scrolling container around the tree (not the tree). */
  #ancestorScroller(): Widget | null {
    for (let node = this.parent; node; node = node.parent) {
      const overflow = widgetKernel(node).state.layout.overflowY;
      if ((overflow === "auto" || overflow === "scroll") && node instanceof Widget) return node;
    }
    return null;
  }

  /** The part of a windowed tree that shows, in its own content's pixels,
   *  when a container around it scrolls too (a tree placed at its full
   *  height in a scrolling page, so its own height is not what shows; a
   *  tree should scroll itself, but this keeps such a placement working). Null when
   *  nothing around it scrolls, or the renderer cannot measure. Watches that
   *  container's scroll and size, so the window follows it. */
  #band(): { top: number; height: number } | null {
    const scroller = this.#ancestorScroller();
    if (!scroller || this.lifecycle !== "mounted") return null;
    if (!this.#watchedScrollers.has(scroller)) {
      this.#watchedScrollers.add(scroller);
      const follow = () => {
        if (this.#windowed && this.lifecycle === "mounted" && this.#ancestorScroller() === scroller)
          this.#renderWindow();
      };
      scroller.onOwnScroll(follow).onResize(({ id }) => {
        if (id === scroller.id) follow();
      });
    }
    const box = this.#layoutRect(this.id);
    const view = box && this.#viewport(box);
    if (!box || !view) return null;
    return {
      top: Math.max(0, view.top - box.top + this.#scrollTop),
      height: Math.max(0, view.bottom - view.top),
    };
  }

  /** Rows per page, for PageUp/PageDown. */
  #pageSize(): number {
    if (this.#windowed)
      return listPageSize(this.#band()?.height ?? this.#viewportHeight, this.#rowHeight);
    return listPageSize(listViewportHeight(this), this.#realized[0]?.measure().height ?? 0);
  }

  /** Roving selection: the focused tree owns the arrow keys (WAI-ARIA tree
   *  pattern). Up/Down/Home/End/PageUp/PageDown walk the visible rows, Right
   *  expands a branch or enters its first child, Left collapses or climbs to
   *  the parent, and Enter does what a click on the selected row does.
   *  Returns whether the key was one of those. */
  #navigate(event: KeyNavigationSample): boolean {
    const { shift, alt, ctrl, meta } = event.modifiers;
    const selected = this.#selected === null ? null : this.#find(this.#selected);
    const index = this.#flatIndexOf(this.#selected);
    const key = listNavigationKey(event);
    if (key) {
      const page = key === "PageUp" || key === "PageDown" ? this.#pageSize() : 1;
      const next = itemAt(this.#flat, listNavigationIndex(key, index, this.#flat.length, page))
        ?.node.id;
      // A clamped press at either end re-selects nothing (no duplicate
      // onSelect: Help would push history, Filer would re-navigate).
      if (next !== undefined && (next !== this.#selected || this.#collapsesSelection(next)))
        this.#keyboardSelect(next);
      return true;
    }
    if (shift || alt || ctrl || meta) return false;
    if (event.key === "Enter") {
      // Multi-select leaves Enter to the app: acting on a whole selection is
      // its call, and a click's select-one would throw the selection away.
      if (this.#multi) return false;
      if (!selected || index < 0) return false;
      this.#selectRow(selected.id);
      this.#reveal(selected.id);
      for (const callback of this.#activateCallbacks.values()) callback(selected.id);
      this.#opened(selected.id, "activate");
      return true;
    }
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return false;
    if (!selected || index < 0) return true;
    if (event.key === "ArrowRight") {
      if (!selected.children) return true;
      if (!this.#expanded.has(selected.id)) this.#toggle(selected);
      else if (selected.children[0]) this.#keyboardSelect(selected.children[0].id);
      return true;
    }
    if (selected.children && this.#expanded.has(selected.id)) this.#toggle(selected);
    else {
      const parent = this.#parentOf(selected.id);
      if (parent) this.#keyboardSelect(parent.id);
    }
    return true;
  }

  // ── Multi-select ─────────────────────────────────────────────────────────

  #ringOn(id: string): boolean {
    return this.#multi && this.#focused && id === this.#selected;
  }

  #paintRing(): void {
    for (const [id, row] of this.#rows) row.ring(this.#ringOn(id));
  }

  /** Visible rows from `from` to `to` inclusive, in that direction; just
   *  `[to]` when `from` is not on screen. */
  #range(from: string, to: string): string[] {
    const a = this.#flatIndexOf(from);
    const b = this.#flatIndexOf(to);
    if (a < 0 || b < 0) return [to];
    const ids = this.#flat.slice(Math.min(a, b), Math.max(a, b) + 1).map((row) => row.node.id);
    return a <= b ? ids : ids.reverse();
  }

  /** Where `id` is among the rows shown; -1 when it is not shown. */
  #flatIndexOf(id: string | null): number {
    return id === null ? -1 : (this.#flatIndex.get(id) ?? -1);
  }

  /** Report a proposal and move the focus/anchor. The rows repaint when the
   *  app answers through `values()`. */
  #propose(values: readonly string[], focus: string, anchor: string, reveal = true): void {
    this.#selected = focus;
    this.#anchor = anchor;
    this.#paintRing();
    if (reveal) this.#reveal(focus);
    this.#proposed = values;
    dbg("propose", values.join(","), "focus", focus);
    const selection: TreeSelection = { values, focus, anchor };
    for (const callback of this.#selectionCallbacks.values()) callback(selection);
  }

  #extend(focus: string, add: boolean): void {
    const anchor = this.#anchor ?? this.#selected ?? focus;
    const range = this.#range(anchor, focus);
    const values = add
      ? [...this.#values, ...range.filter((id) => !this.#valueSet.has(id))]
      : range;
    this.#propose(values, focus, anchor);
  }

  #toggleValue(id: string): void {
    const values = this.#valueSet.has(id)
      ? this.#values.filter((value) => value !== id)
      : [...this.#values, id];
    this.#propose(values, id, id);
  }

  #pressMulti(id: string, modifiers: TreePressModifiers): WidgetEventResponse {
    const node = this.#find(id);
    if (!node) return { type: "consume" };
    if (modifiers.range) this.#extend(id, modifiers.toggle);
    else if (modifiers.toggle) this.#toggleValue(id);
    else {
      this.#propose([id], id, id);
      // A plain click opens a branch, as in single-select.
      if (node.children && !this.#expanded.has(id)) this.#toggle(node);
    }
    return { type: "consume" };
  }

  /** The keys that differ from single-select: Shift+navigation extends the
   *  range, Ctrl/Cmd+navigation moves the focus row alone, Space toggles it.
   *  Plain navigation falls through to `#navigate`, which selects one row. */
  #navigateMulti(event: KeyNavigationSample): boolean {
    const { shift, alt, ctrl, meta } = event.modifiers;
    if (alt) return false;
    const mod = ctrl || meta;
    if (event.key === " " && !shift) {
      if (this.#selected !== null && this.#flatIndex.has(this.#selected))
        this.#toggleValue(this.#selected);
      return true;
    }
    if (!shift && !mod) return false;
    const key = listNavigationKey({ key: event.key, modifiers: NO_KEY_MODIFIERS });
    if (!key) return false;
    const index = this.#flatIndexOf(this.#selected);
    const page = key === "PageUp" || key === "PageDown" ? this.#pageSize() : 1;
    const next = itemAt(this.#flat, listNavigationIndex(key, index, this.#flat.length, page))?.node
      .id;
    if (next === undefined) return true;
    if (shift) this.#extend(next, false);
    else {
      this.#selected = next;
      this.#paintRing();
      this.#reveal(next);
    }
    return true;
  }

  /** Select from the keyboard: the same value + onSelect a click reports,
   *  without the click's expand-on-select, so walking past a collapsed branch
   *  does not open it. */
  #keyboardSelect(id: string): void {
    const node = this.#find(id);
    if (!node) return;
    if (this.#multi) {
      this.#propose([id], id, id);
      return;
    }
    this.#setSelected(id);
    for (const callback of this.#selectCallbacks.values())
      callback(id, node.children !== undefined ? "branch" : "leaf");
    this.#opened(id, "select");
    this.#reveal(id);
  }

  /** Tells the layouts following this tree's picks that a row opened. A
   *  tree whose rows open on activation (a double-click or Enter: a project
   *  explorer) opens nothing by selecting one; one without opens by
   *  selecting. A row with a check box is a setting (Atlas's Layers): its
   *  press toggles or selects it and opens nothing. */
  #opened(id: string, how: "select" | "activate"): void {
    if (!this.#pickListeners.size) return;
    if ((how === "activate") !== this.#activateCallbacks.size > 0) return;
    const node = this.#find(id);
    if (!node || node.check !== undefined) return;
    const pick = { branch: how === "select" && node.children !== undefined };
    for (const listener of this.#pickListeners.values()) listener(pick);
  }

  /** Collapsing an ancestor hides the selected row. Point the highlight at
   *  the nearest ancestor that is still on screen so the next key moves from
   *  there instead of from "nothing selected". This is not a user selection:
   *  `expanded()` runs in the middle of a refresh that then calls `value()`,
   *  and reporting `onSelect` would navigate (Filer changes folder). */
  #keepSelectionVisible(): void {
    const id = this.#selected;
    if (id === null || this.#revealing) return;
    if (this.#flatIndex.has(id)) return;
    if (!this.#find(id)) return;
    let cursor = id;
    while (cursor) {
      const parent = this.#parentOf(cursor);
      if (!parent) return;
      if (this.#flatIndex.has(parent.id)) {
        // A visibility repair, not a choice. onSelect would navigate the
        // caller (Filer's refresh calls expanded() and then value()).
        this.#selected = parent.id;
        this.#render();
        this.#reveal(parent.id);
        return;
      }
      cursor = parent.id;
    }
  }

  /** Whether selecting `id` alone changes a multi-selection (a plain arrow
   *  clamped at an end still collapses a range to its focus row). */
  #collapsesSelection(id: string): boolean {
    return this.#multi && !(this.#values.length === 1 && this.#values[0] === id);
  }

  #reveal(id: string): void {
    if (this.#windowed) {
      const index = this.#flatIndexOf(id);
      if (index >= 0) this.#scrollWindowTo(index, "nearest");
      return;
    }
    const row = this.#rows.get(id);
    if (row?.lifecycle === "mounted" && this.#realized.includes(row)) row.scrollIntoView();
  }

  /** Scrolls a windowed tree so the row at `index` shows ("nearest": the
   *  least scrolling; "center": in the middle unless it already shows), and
   *  realizes the rows there. Rows are one height, so this is arithmetic. */
  #scrollWindowTo(index: number, block: "nearest" | "center"): void {
    if (this.#band()) {
      // A container around the tree scrolls: realize the row (around it, if
      // it is outside the window), and let it scroll that container; the
      // container's scroll then windows the tree where it lands.
      const range = this.#window();
      if (index < range.start || index >= range.end)
        this.#realize({
          start: Math.max(0, index - WINDOW_OVERSCAN),
          end: Math.min(this.#flat.length, index + WINDOW_OVERSCAN + 1),
        });
      else this.#renderWindow();
      const row = this.#rows.get(requiredItem(this.#flat, index).node.id);
      if (row?.lifecycle === "mounted" && this.#realized.includes(row)) row.scrollIntoView(block);
      return;
    }
    const top = index * this.#rowHeight;
    const nearest = revealTop(this.#scrollTop, this.#viewportHeight, top, this.#rowHeight);
    const next =
      block === "center" && nearest !== this.#scrollTop
        ? Math.max(0, top - Math.max(0, this.#viewportHeight - this.#rowHeight) / 2)
        : nearest;
    const moved = next !== this.#scrollTop;
    if (moved) {
      this.#scrollTop = next;
      this.#renderWindow();
      if (this.lifecycle === "mounted") this.scrollTo(this.#scrollLeft, this.#scrollTop);
    }
    // A tree that grows to its rows is scrolled by its pane instead:
    // its own scroll never moves, so the realized row scrolls that one in.
    const row = this.#rows.get(requiredItem(this.#flat, index).node.id);
    if (row?.lifecycle === "mounted" && this.#realized.includes(row))
      row.scrollIntoView(moved ? "nearest" : block);
  }

  /** Reveal `#pendingReveal`: open its collapsed ancestors, report them,
   *  then scroll its row in. Stays pending while the node is unknown or the
   *  tree is not laid out (unmounted, or a hidden tab with no height). */
  #revealPending(): void {
    const id = this.#pendingReveal;
    if (this.#revealing || id === null || !this.#find(id)) return;
    const opened: string[] = [];
    for (let parent = this.#parentOf(id); parent; parent = this.#parentOf(parent.id)) {
      if (this.#expanded.has(parent.id)) continue;
      this.#expanded.add(parent.id);
      opened.unshift(parent.id);
    }
    dbg("reveal", id, "opened", opened.join(","));
    if (opened.length) {
      this.#render();
      // An app that mirrors expansion re-pushes `expanded()` from each
      // report, one ancestor at a time (Help). Its partial sets close the
      // deeper ancestors for a moment; that must not move the selection to
      // a parent, nor start a nested reveal.
      this.#revealing = true;
      try {
        for (const parent of opened)
          for (const callback of this.#toggleCallbacks.values()) callback(parent, true);
      } finally {
        this.#revealing = false;
      }
      // A handler selected something else meanwhile: reveal that instead.
      if (this.#pendingReveal !== id) {
        this.#revealPending();
        return;
      }
    }
    // Scrolled only now, with the rows the app finally left: an earlier
    // scroll would be clamped away while a partial set shortened the tree.
    const index = this.#flatIndexOf(id);
    if (index < 0) {
      // The app closed an ancestor again: its call, not ours to fight.
      this.#pendingReveal = null;
      return;
    }
    if (this.lifecycle !== "mounted") return;
    const box = this.#layoutRect(this.id);
    if (box && box.height <= 0) return;
    this.#pendingReveal = null;
    if (this.#windowed) {
      this.#scrollWindowTo(index, "center");
      return;
    }
    const row = this.#rows.get(id);
    if (!row) return;
    const view = box && this.#viewport(box);
    const rect = this.#layoutRect(row.id);
    if (view && rect && rect.top >= view.top && rect.bottom <= view.bottom) return;
    row.scrollIntoView("center");
  }

  /** The part of the tree that shows: its box clipped by every scrolling
   *  container around it (a tree that grows to its rows scrolls in its
   *  pane). Null when the renderer cannot say. */
  #viewport(box: Rect): { top: number; bottom: number } | null {
    let top = box.top;
    let bottom = box.bottom;
    for (let node = this.parent; node; node = node.parent) {
      const overflow = widgetKernel(node).state.layout.overflowY;
      if (overflow !== "auto" && overflow !== "scroll") continue;
      const rect = this.#layoutRect(node.id);
      if (!rect) return null;
      top = Math.max(top, rect.top);
      bottom = Math.min(bottom, rect.bottom);
    }
    return { top, bottom };
  }

  /** A widget's laid-out box, or null when the renderer cannot say. */
  #layoutRect(id: WidgetId): Rect | null {
    const result = this.invokeRenderer({ type: "measure-layout", id });
    return result.type === "rect" ? result.rect : null;
  }

  #parentOf(id: string, nodes: readonly TreeNode[] = this.#nodes): TreeNode | null {
    for (const node of nodes) {
      if (!node.children) continue;
      if (node.children.some((child) => child.id === id)) return node;
      const found = this.#parentOf(id, node.children);
      if (found) return found;
    }
    return null;
  }

  #find(id: string, nodes: readonly TreeNode[] = this.#nodes): TreeNode | null {
    for (const node of nodes) {
      if (node.id === id) return node;
      if (node.children) {
        const found = this.#find(id, node.children);
        if (found) return found;
      }
    }
    return null;
  }

  #selectRow(id: string): WidgetEventResponse {
    const node = this.#find(id);
    if (!node) return { type: "consume" };
    const branch = node.children !== undefined;
    this.#setSelected(id);
    for (const callback of this.#selectCallbacks.values()) callback(id, branch ? "branch" : "leaf");
    this.#opened(id, "select");
    if (branch && !this.#expanded.has(id)) this.#toggle(node);
    return { type: "consume" };
  }

  #toggleTwisty(id: string): WidgetEventResponse | undefined {
    const node = this.#find(id);
    if (!node?.children) return;
    this.#toggle(node);
    return { type: "consume" };
  }

  #toggle(node: TreeNode): void {
    const expanded = !this.#expanded.has(node.id);
    if (expanded) this.#expanded.add(node.id);
    else this.#expanded.delete(node.id);
    this.#render();
    this.#keepSelectionVisible();
    for (const callback of this.#toggleCallbacks.values()) callback(node.id, expanded);
  }

  #contextRow(id: string, event: ContextPressSample): WidgetEventResponse {
    const node = this.#find(id);
    if (node) {
      for (const callback of this.#contextCallbacks.values()) {
        callback({
          kind: node.children !== undefined ? "branch" : "leaf",
          id,
          x: event.clientX,
          y: event.clientY,
        });
      }
    }
    return { type: "consume" };
  }

  #dragRow(id: string, event: DragSample): WidgetEventResponse | undefined {
    if (this.#reorder) return this.#reorderRow(id, event);
    if (!this.#dndEnabled) return;
    if (event.phase === "start") {
      this.#dragId = id;
      this.#dragIds = this.#dragSelection(id);
      this.#dragSelects = this.#multi && !this.#valueSet.has(id);
      this.#showDrop(undefined);
      return { type: "prevent-default" };
    }
    if (this.#dragId !== id) return;
    if (event.phase === "cancel") {
      this.#dragId = null;
      this.#dragSelects = false;
      this.#showDrop(undefined);
      return { type: "prevent-default" };
    }
    if (Math.hypot(event.deltaX, event.deltaY) < 4) return { type: "prevent-default" };
    this.#selectDragged(id);
    const target = this.#dropTargetAt(event.clientX, event.clientY);
    if (event.phase === "move") {
      this.#showDrop(target);
      return { type: "prevent-default" };
    }
    const source = this.#dragId;
    const ids = this.#dragIds;
    this.#dragId = null;
    this.#showDrop(undefined);
    if (target !== undefined) {
      for (const callback of this.#moveCallbacks.values()) callback(source, target, ids);
    }
    return { type: "consume" };
  }

  #reorderRow(id: string, event: DragSample): WidgetEventResponse | undefined {
    if (this.#renaming()) return;
    if (event.phase === "start") {
      this.#dragId = id;
      this.#dragIds = this.#dragBlock(id);
      this.#dragSelects = this.#multi && !this.#valueSet.has(id);
      this.#showInsertion(null);
      return { type: "prevent-default" };
    }
    if (this.#dragId !== id) return;
    if (event.phase === "cancel") {
      this.#dragId = null;
      this.#dragSelects = false;
      this.#showInsertion(null);
      return { type: "prevent-default" };
    }
    if (Math.hypot(event.deltaX, event.deltaY) < 4) return { type: "prevent-default" };
    this.#selectDragged(id);
    const insertion = this.#insertionAt(id, this.#dragIds, event.clientX, event.clientY);
    if (event.phase === "move") {
      this.#showInsertion(insertion);
      return { type: "prevent-default" };
    }
    this.#dragId = null;
    this.#showInsertion(null);
    if (insertion) {
      const move: TreeReorder = {
        id: insertion.id,
        ids: insertion.ids,
        parent: insertion.parent,
        index: insertion.index,
      };
      for (const callback of this.#reorderCallbacks.values()) callback(move);
    }
    return { type: "consume" };
  }

  /** What a `dnd()` drag from `id` moves: the row alone, or — when it is part
   *  of a multi-selection — every selected row in tree order, less those
   *  inside another selected row (the parent carries them). */
  #dragSelection(id: string): readonly string[] {
    if (!this.#multi || !this.#valueSet.has(id)) return [id];
    const ids: string[] = [];
    const walk = (nodes: readonly TreeNode[]) => {
      for (const node of nodes) {
        if (this.#valueSet.has(node.id)) ids.push(node.id);
        else if (node.children) walk(node.children);
      }
    };
    walk(this.#nodes);
    return ids;
  }

  /** The convention every file manager follows: dragging a row that is not
   *  part of the selection selects it (alone) as the drag gets going. */
  #selectDragged(id: string): void {
    if (!this.#dragSelects) return;
    this.#dragSelects = false;
    // The row is under the pointer: no scroll mid-drag.
    this.#propose([id], id, id, false);
  }

  /** What a sortable drag from `id` moves: the row alone, or — when it is part of a
   *  multi-selection — the selected rows that share its parent, in tree
   *  order. Selected rows under other parents stay where they are. */
  #dragBlock(id: string): readonly string[] {
    if (!this.#multi || !this.#valueSet.has(id)) return [id];
    return this.#siblings(this.#parentOf(id)?.id ?? null)
      .filter((sibling) => this.#valueSet.has(sibling.id))
      .map((sibling) => sibling.id);
  }

  /** The landing for the block `ids` (dragged from `id`) under the pointer:
   *  before/after the hovered row among its siblings, or first inside an open
   *  branch. Null outside the tree, inside a dragged subtree, for a no-op, or
   *  when vetoed. */
  #insertionAt(id: string, ids: readonly string[], x: number, y: number): TreeInsertion | null {
    const root = this.measure();
    if (x < root.left || x > root.right || y < root.top || y > root.bottom) return null;
    // The pointer is over the view, and every row there is realized.
    for (const row of this.#realized) {
      const bounds = row.measure();
      if (y < bounds.top || y > bounds.bottom) continue;
      const node = this.#find(row.nodeId);
      if (!node || ids.some((dragged) => this.#isWithin(node.id, dragged))) return null;
      const lower = y > bounds.top + bounds.height / 2;
      let parent: string | null;
      let slot: number;
      if (lower && node.children && this.#expanded.has(node.id)) {
        parent = node.id;
        slot = 0;
      } else {
        parent = this.#parentOf(node.id)?.id ?? null;
        const siblings = this.#siblings(parent);
        slot = siblings.findIndex((sibling) => sibling.id === node.id) + (lower ? 1 : 0);
      }
      // Count the slot among the siblings once the dragged rows are out.
      const moving = new Set(ids);
      const siblings = this.#siblings(parent);
      const index = slot - siblings.slice(0, slot).filter((s) => moving.has(s.id)).length;
      const rest = siblings.filter((sibling) => !moving.has(sibling.id));
      const block = siblings.filter((sibling) => moving.has(sibling.id));
      // Landing among its own siblings exactly where the block already is.
      if (block.length === ids.length) {
        const after = [...rest.slice(0, index), ...block, ...rest.slice(index)];
        if (after.every((sibling, i) => sibling === siblings[i])) return null;
      }
      const move: TreeReorder = { id, ids, parent, index };
      if (!this.#reorder?.(move)) return null;
      return { ...move, row: node.id, edge: lower ? "after" : "before" };
    }
    return null;
  }

  #siblings(parent: string | null): readonly TreeNode[] {
    if (parent === null) return this.#nodes;
    return this.#find(parent)?.children ?? [];
  }

  #showInsertion(insertion: TreeInsertion | null): void {
    for (const [rowId, row] of this.#rows)
      row.dropTarget(insertion?.row === rowId ? insertion.edge : false);
  }

  #dropTargetAt(x: number, y: number): TreeDropTarget {
    const root = this.measure();
    if (x < root.left || x > root.right || y < root.top || y > root.bottom) return undefined;
    for (const row of this.#realized) {
      const bounds = row.measure();
      if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) continue;
      const node = this.#find(row.nodeId);
      if (!node?.children) return undefined;
      if (this.#dragIds.some((dragged) => this.#isWithin(node.id, dragged))) return undefined;
      return node.id;
    }
    return null;
  }

  #isWithin(candidateId: string, ancestorId: string): boolean {
    if (candidateId === ancestorId) return true;
    const ancestor = this.#find(ancestorId);
    return ancestor?.children ? this.#containsId(ancestor.children, candidateId) : false;
  }

  #containsId(nodes: readonly TreeNode[], id: string): boolean {
    for (const node of nodes) {
      if (node.id === id) return true;
      if (node.children && this.#containsId(node.children, id)) return true;
    }
    return false;
  }

  #showDrop(target: TreeDropTarget): void {
    this.paint({
      outline:
        target === null
          ? { width: 1, color: colorPaint(accentColor(0.85)), offset: -1 }
          : undefined,
    });
    for (const [id, row] of this.#rows) row.dropTarget(target === id);
  }
}
