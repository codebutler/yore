// Retained Tree widget (#950).

import type { WidgetEventResponse } from "../../platform/renderer/types.ts";
import {
  listNavigationIndex,
  listNavigationKey,
  listPageSize,
  listViewportHeight,
} from "../list-navigation.ts";
import { root, signal } from "../reactive.ts";
import { Box } from "./box.ts";
import { Icon } from "./icon.ts";
import { Input } from "./input.ts";
import { Span } from "./span.ts";
import {
  type ContextPressSample,
  type DragSample,
  Widget,
  insets,
  accentColor,
  inheritColor,
  transparentColor,
  windowColor,
} from "./widget.ts";

/** A small on/off button at the end of a row (a layer's lock or eye). */
export interface TreeNodeToggle {
  readonly id: string;
  /** Shown while on. */
  readonly icon: string;
  /** Shown, dimmed, while off; defaults to `icon`. */
  readonly offIcon?: string;
  readonly label: string;
  readonly on: boolean;
}

export interface TreeNode {
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  readonly count?: number;
  readonly children?: TreeNode[];
  /** Drawn dimmed (a hidden layer). */
  readonly muted?: boolean;
  readonly toggles?: readonly TreeNodeToggle[];
  /** Opt this row out of rename when the tree has `onRename`. */
  readonly renamable?: boolean;
}

/** Where a sibling reorder drop lands: under `parent` (null = the top
 *  level) at `index` among that parent's children once `id` is taken out. */
export interface TreeReorder {
  readonly id: string;
  readonly parent: string | null;
  readonly index: number;
}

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
type KeyNavigationSample = Parameters<typeof listNavigationKey>[0];
type TreeContext = { kind: "branch" | "leaf" | "root"; id: string; x: number; y: number };

interface TreeRowActions {
  select(id: string): WidgetEventResponse;
  toggle(id: string): WidgetEventResponse | void;
  context(id: string, event: ContextPressSample): WidgetEventResponse;
  drag(id: string, event: DragSample): WidgetEventResponse | void;
  activate(id: string): WidgetEventResponse | void;
  rowToggle(id: string, toggle: string, on: boolean): WidgetEventResponse;
}

class TreeRow extends Box {
  readonly #twisty = new Icon("").w(14).h(14).flexNone().opacity(0.7);
  readonly #nodeIcon = new Icon("").w(16).h(16).flexNone();
  readonly #label = new Span().grow().minW(0).ellipsis();
  readonly #count = new Span()
    .opacity(0.55)
    .size(12)
    .tabularNums()
    .flexNone()
    .layout({ margin: insets(0, 0, 0, 2) });
  readonly #tools = new Box().flexRow().gap(2).flexNone().hidden();
  readonly #selected = signal(false);
  #toolsKey = "";
  #rename: Input | null = null;
  #node: TreeNode;

  constructor(
    node: TreeNode,
    private readonly actions: TreeRowActions,
  ) {
    super();
    this.#node = node;
    this.flexRow()
      .gap(4)
      .padY(1)
      .padR(4)
      .cursor("pointer")
      .hover((style) => style.bg(accentColor(0.08)))
      .selected(this.#selected, (style) => style.bg(accentColor(0.22)))
      // One press handler: a consumed press stops the widget's other handlers,
      // so the second click of a double-click is routed here.
      .onClick((event) => {
        if (event.clickCount === 2) {
          const activated = this.actions.activate(this.#node.id);
          if (activated) return activated;
        }
        return this.actions.select(this.#node.id);
      })
      .onContextPress((event) => this.actions.context(this.#node.id, event))
      .onDrag((event) => this.actions.drag(this.#node.id, event));
    // Buttons inside a draggable row opt out of the drag: its pointer capture
    // would retarget their click to the row.
    this.#twisty
      .hover((style) => style.opacity(1))
      .noDrag()
      .onClick(() => this.actions.toggle(this.#node.id));
    this.children([this.#twisty, this.#nodeIcon, this.#label, this.#count, this.#tools]);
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
    this.#selected.set(selected);
    this.#twisty
      .name(branch ? (expanded ? "chevron-down" : "chevron-right") : "")
      .semantics({ label: branch ? (expanded ? "Collapse" : "Expand") : undefined });
    this.#nodeIcon
      .name(node.icon?.replace(/^px-/, "") ?? "")
      .hidden(node.icon === undefined)
      .opacity(node.muted ? 0.45 : 1);
    this.#label
      .text(node.label || "")
      .weight(branch ? 600 : 400)
      .opacity(node.muted ? 0.55 : 1);
    this.#count
      .text(node.count === undefined ? "" : `(${node.count})`)
      .hidden(node.count === undefined);
    this.#updateTools(node.toggles ?? []);
  }

  #updateTools(toggles: readonly TreeNodeToggle[]): void {
    const key = toggles
      .map((t) => `${t.id}\0${t.icon}\0${t.offIcon}\0${t.label}\0${t.on}`)
      .join("\n");
    if (key === this.#toolsKey) return;
    this.#toolsKey = key;
    while (this.#tools.childNodes.length) this.#tools.childNodes[0]!.dispose();
    this.#tools.hidden(toggles.length === 0).children(
      toggles.map((toggle) =>
        new Icon(toggle.on ? toggle.icon : (toggle.offIcon ?? toggle.icon))
          .w(16)
          .h(16)
          .flexNone()
          .opacity(toggle.on ? 0.9 : 0.3)
          .hover((style) => style.opacity(1))
          .tooltip(toggle.label)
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
    const input = new Input({ bare: true })
      .value(original)
      .font("inherit")
      .color(inheritColor())
      .bg(windowColor())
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
      .onEnter(() => end(true, true))
      .onEscape(() => end(false, true))
      .onBlurValue(() => end(true, false));
    input.focus().setTextSelection({ start: 0, end: original.length });
  }

  dropTarget(value: boolean | "before" | "after"): void {
    this.paint({
      outline: value === true ? { width: 1, color: accentColor(0.85), offset: -1 } : undefined,
      // An insertion line on the edge the drop lands against, drawn inside
      // the row so nothing shifts.
      shadow:
        value === "before" || value === "after"
          ? {
              color: accentColor(0.9),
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

export class Tree extends Widget {
  #nodes: readonly TreeNode[] = [];
  #expanded = new Set<string>();
  #selected: string | null = null;
  #dndEnabled = false;
  #reorder: ((move: TreeReorder) => boolean) | null = null;
  #dragId: string | null = null;
  #rows = new Map<string, TreeRow>();
  #visibleRows: TreeRow[] = [];
  #selectCallbacks: Array<(id: string, kind: "branch" | "leaf") => void> = [];
  #toggleCallbacks: Array<(id: string, expanded: boolean) => void> = [];
  #contextCallbacks: Array<(detail: TreeContext) => void> = [];
  #moveCallbacks: Array<(sourceId: string, targetId: string | null) => void> = [];
  #keyCallbacks: Array<(key: string, preventDefault: () => void) => void> = [];
  #renameCallbacks: Array<(id: string, name: string) => void> = [];
  #rowToggleCallbacks: Array<(id: string, toggle: string, on: boolean) => void> = [];
  #reorderCallbacks: Array<(move: TreeReorder) => void> = [];

  constructor() {
    super("tree", "scroll-region");
    this.scroll()
      .thinScrollbar()
      .mono()
      .size(14)
      .noSelect()
      .semantics({ role: "tree", focusable: true })
      // One Tab stop for the whole tree; arrows move the selection inside it.
      .focusStop()
      // The desktop's dashed accent ring (Button's), inset so the scrolling
      // edge does not clip it, instead of the browser's own outline.
      .focusStyle((style) => style.outline(accentColor(0.55), 1, -1, "dashed"))
      .onContextPress((event) => {
        for (const callback of this.#contextCallbacks) {
          callback({ kind: "root", id: "", x: event.clientX, y: event.clientY });
        }
        return { type: "prevent-default" };
      })
      .onKeyEvent((event) => {
        if (event.kind !== "down") return;
        // A row's rename field owns its keys (Enter/Escape it consumes).
        if (this.#renaming()) return;
        let prevented = false;
        for (const callback of this.#keyCallbacks)
          callback(event.key, () => void (prevented = true));
        if (prevented) return { type: "prevent-default" };
        if (event.composing) return;
        const { shift, alt, ctrl, meta } = event.modifiers;
        if (event.key === "F2" && !shift && !alt && !ctrl && !meta && this.#selected !== null)
          return this.beginRename(this.#selected) ? { type: "consume" } : undefined;
        return this.#navigate(event) ? { type: "consume" } : undefined;
      });
    this.own(() => {
      for (const row of this.#rows.values()) row.dispose();
      this.#rows.clear();
    });
  }

  nodes(value: readonly TreeNode[]): this {
    this.#nodes = value;
    this.#render();
    return this;
  }

  expanded(value: Iterable<string>): this {
    this.#expanded = new Set(value);
    this.#render();
    this.#keepSelectionVisible();
    return this;
  }

  value(value: string | null): this {
    this.#selected = value;
    this.#render();
    // A refresh names the open row after expanded(), and that row may sit
    // under a branch the refresh just closed. Anchor the keyboard there
    // without reporting a selection.
    this.#keepSelectionVisible();
    return this;
  }

  dnd(): this {
    this.#dndEnabled = true;
    this.#render();
    return this;
  }

  expand(id: string): this {
    if (this.#expanded.has(id)) return this;
    this.#expanded.add(id);
    this.#render();
    return this;
  }

  onSelect(callback: (id: string, kind: "branch" | "leaf") => void): this {
    this.#selectCallbacks.push(callback);
    return this;
  }

  onToggle(callback: (id: string, expanded: boolean) => void): this {
    this.#toggleCallbacks.push(callback);
    return this;
  }

  onContext(callback: (detail: TreeContext) => void): this {
    this.#contextCallbacks.push(callback);
    return this;
  }

  onMove(callback: (sourceId: string, targetId: string | null) => void): this {
    this.#moveCallbacks.push(callback);
    return this;
  }

  onKeys(callback: (key: string, preventDefault: () => void) => void): this {
    this.#keyCallbacks.push(callback);
    return this;
  }

  /** Enable inline rename: F2 on the selected row or a double-click swaps
   *  its label for a text field. Enter or leaving the field reports the
   *  trimmed name (only when it changed); Escape cancels. The report is a
   *  REQUEST — the row shows the node's label until `nodes()` says
   *  otherwise, so a rejected name simply stays the old one. */
  onRename(callback: (id: string, name: string) => void): this {
    this.#renameCallbacks.push(callback);
    return this;
  }

  /** Start renaming a row (a menu's Rename). False when rename is not
   *  enabled, the row is not on screen, or the node opts out. */
  beginRename(id: string): boolean {
    if (!this.#renameCallbacks.length || this.#renaming()) return false;
    const node = this.#find(id);
    const row = this.#rows.get(id);
    if (!node || node.renamable === false || !row || !this.#visibleRows.includes(row)) return false;
    this.#reveal(id);
    row.beginRename((name, refocus) => {
      // Enter and Escape return the keys to the tree. A click-away blur must
      // not: the control the user clicked already holds focus.
      if (refocus && row.lifecycle !== "disposed" && this.lifecycle !== "disposed") this.focus();
      if (name === null) return;
      for (const callback of this.#renameCallbacks) callback(id, name);
    });
    return true;
  }

  /** A row toggle was pressed: `on` is the state it asks for. */
  onRowToggle(callback: (id: string, toggle: string, on: boolean) => void): this {
    this.#rowToggleCallbacks.push(callback);
    return this;
  }

  /** Enable drag-to-reorder among siblings: the drop line sits between rows
   *  (the lower half of an open branch lands as its first child). `accept`
   *  vetoes a landing before it is drawn. Distinct from `dnd()`, which drops
   *  INTO branches and reports through `onMove`. */
  sortable(accept: (move: TreeReorder) => boolean = () => true): this {
    this.#reorder = accept;
    this.#render();
    return this;
  }

  onReorder(callback: (move: TreeReorder) => void): this {
    this.#reorderCallbacks.push(callback);
    return this;
  }

  #renaming(): boolean {
    for (const row of this.#rows.values()) if (row.renaming) return true;
    return false;
  }

  #render(): void {
    const known = new Set<string>();
    const visit = (nodes: readonly TreeNode[]): void => {
      for (const node of nodes) {
        if (known.has(node.id)) throw new Error(`duplicate tree node id: ${node.id}`);
        known.add(node.id);
        if (node.children) visit(node.children);
      }
    };
    visit(this.#nodes);
    const rows: TreeRow[] = [];
    // Rows own their bindings. Built under the caller's owner (an app that
    // drives `nodes()` from an effect), a re-run of that effect would dispose
    // every row's `selected` binding and freeze the highlight.
    root(() => this.#renderNodes(this.#nodes, 0, rows));
    this.#visibleRows = rows;
    this.replaceChildren(rows);
    for (const [id, row] of this.#rows) {
      if (known.has(id)) continue;
      row.dispose();
      this.#rows.delete(id);
    }
  }

  #renderNodes(nodes: readonly TreeNode[], depth: number, rows: TreeRow[]): void {
    for (const node of nodes) {
      const branch = node.children !== undefined;
      const open = branch && this.#expanded.has(node.id);
      let row = this.#rows.get(node.id);
      if (!row) {
        row = new TreeRow(node, {
          // The press is consumed, so the browser will not focus the tree;
          // a click puts the keys here (SelectList's rule) so the arrows
          // that follow walk the tree instead of reaching the window.
          select: (id) => {
            this.focus();
            return this.#selectRow(id);
          },
          toggle: (id) => this.#toggleTwisty(id),
          context: (id, event) => this.#contextRow(id, event),
          drag: (id, event) => this.#dragRow(id, event),
          activate: (id) => (this.beginRename(id) ? { type: "consume" } : undefined),
          rowToggle: (id, toggle, on) => {
            for (const callback of this.#rowToggleCallbacks) callback(id, toggle, on);
            return { type: "consume" };
          },
        });
        this.#rows.set(node.id, row);
      }
      row.update(
        node,
        depth,
        open,
        node.id === this.#selected,
        this.#dndEnabled || this.#reorder !== null,
      );
      rows.push(row);
      if (open && node.children) this.#renderNodes(node.children, depth + 1, rows);
    }
  }

  /** Roving selection: the focused tree owns the arrow keys (WAI-ARIA tree
   *  pattern). Up/Down/Home/End/PageUp/PageDown walk the visible rows, Right
   *  expands a branch or enters its first child, Left collapses or climbs to
   *  the parent, and Enter does what a click on the selected row does.
   *  Returns whether the key was one of those. */
  #navigate(event: KeyNavigationSample): boolean {
    const { shift, alt, ctrl, meta } = event.modifiers;
    const selected = this.#selected === null ? null : this.#find(this.#selected);
    const index = this.#visibleRows.findIndex((row) => row.nodeId === this.#selected);
    const key = listNavigationKey(event);
    if (key) {
      const page =
        key === "PageUp" || key === "PageDown"
          ? listPageSize(listViewportHeight(this), this.#visibleRows[0]?.measure().height ?? 0)
          : 1;
      const next =
        this.#visibleRows[listNavigationIndex(key, index, this.#visibleRows.length, page)];
      // A clamped press at either end re-selects nothing (no duplicate
      // onSelect: Help would push history, Filer would re-navigate).
      if (next && next.nodeId !== this.#selected) this.#keyboardSelect(next.nodeId);
      return true;
    }
    if (shift || alt || ctrl || meta) return false;
    if (event.key === "Enter") {
      if (!selected || index < 0) return false;
      this.#selectRow(selected.id);
      this.#reveal(selected.id);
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

  /** Select from the keyboard: the same value + onSelect a click reports,
   *  without the click's expand-on-select, so walking past a collapsed branch
   *  does not open it. */
  #keyboardSelect(id: string): void {
    const node = this.#find(id);
    if (!node) return;
    this.value(id);
    for (const callback of this.#selectCallbacks)
      callback(id, node.children !== undefined ? "branch" : "leaf");
    this.#reveal(id);
  }

  /** Collapsing an ancestor hides the selected row. Point the highlight at
   *  the nearest ancestor that is still on screen so the next key moves from
   *  there instead of from "nothing selected". This is not a user selection:
   *  `expanded()` runs in the middle of a refresh that then calls `value()`,
   *  and reporting `onSelect` would navigate (Filer changes folder). */
  #keepSelectionVisible(): void {
    const id = this.#selected;
    if (id === null) return;
    if (this.#visibleRows.some((row) => row.nodeId === id)) return;
    if (!this.#find(id)) return;
    let cursor = id;
    while (cursor) {
      const parent = this.#parentOf(cursor);
      if (!parent) return;
      if (this.#visibleRows.some((row) => row.nodeId === parent.id)) {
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

  #reveal(id: string): void {
    const row = this.#rows.get(id);
    if (row?.lifecycle === "mounted" && this.#visibleRows.includes(row)) row.scrollIntoView();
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
    this.value(id);
    for (const callback of this.#selectCallbacks) callback(id, branch ? "branch" : "leaf");
    if (branch && !this.#expanded.has(id)) this.#toggle(node);
    return { type: "consume" };
  }

  #toggleTwisty(id: string): WidgetEventResponse | void {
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
    for (const callback of this.#toggleCallbacks) callback(node.id, expanded);
  }

  #contextRow(id: string, event: ContextPressSample): WidgetEventResponse {
    const node = this.#find(id);
    if (node) {
      for (const callback of this.#contextCallbacks) {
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

  #dragRow(id: string, event: DragSample): WidgetEventResponse | void {
    if (this.#reorder) return this.#reorderRow(id, event);
    if (!this.#dndEnabled) return;
    if (event.phase === "start") {
      this.#dragId = id;
      this.#showDrop(undefined);
      return { type: "prevent-default" };
    }
    if (this.#dragId !== id) return;
    if (event.phase === "cancel") {
      this.#dragId = null;
      this.#showDrop(undefined);
      return { type: "prevent-default" };
    }
    if (Math.hypot(event.deltaX, event.deltaY) < 4) return { type: "prevent-default" };
    const target = this.#dropTargetAt(event.clientX, event.clientY);
    if (event.phase === "move") {
      this.#showDrop(target);
      return { type: "prevent-default" };
    }
    const source = this.#dragId;
    this.#dragId = null;
    this.#showDrop(undefined);
    if (target !== undefined) {
      for (const callback of this.#moveCallbacks) callback(source, target);
    }
    return { type: "consume" };
  }

  #reorderRow(id: string, event: DragSample): WidgetEventResponse | void {
    if (this.#renaming()) return;
    if (event.phase === "start") {
      this.#dragId = id;
      this.#showInsertion(null);
      return { type: "prevent-default" };
    }
    if (this.#dragId !== id) return;
    if (event.phase === "cancel") {
      this.#dragId = null;
      this.#showInsertion(null);
      return { type: "prevent-default" };
    }
    if (Math.hypot(event.deltaX, event.deltaY) < 4) return { type: "prevent-default" };
    const insertion = this.#insertionAt(id, event.clientX, event.clientY);
    if (event.phase === "move") {
      this.#showInsertion(insertion);
      return { type: "prevent-default" };
    }
    this.#dragId = null;
    this.#showInsertion(null);
    if (insertion) {
      const move: TreeReorder = {
        id: insertion.id,
        parent: insertion.parent,
        index: insertion.index,
      };
      for (const callback of this.#reorderCallbacks) callback(move);
    }
    return { type: "consume" };
  }

  /** The landing for `id` under the pointer: before/after the hovered row
   *  among its siblings, or first inside an open branch. Null outside the
   *  tree, inside the dragged subtree, for a no-op, or when vetoed. */
  #insertionAt(id: string, x: number, y: number): TreeInsertion | null {
    const root = this.measure();
    if (x < root.left || x > root.right || y < root.top || y > root.bottom) return null;
    for (const row of this.#visibleRows) {
      const bounds = row.measure();
      if (y < bounds.top || y > bounds.bottom) continue;
      const node = this.#find(row.nodeId);
      if (!node || this.#isWithin(node.id, id)) return null;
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
      // Count the slot among the siblings once the dragged row is out.
      const siblings = this.#siblings(parent);
      const from = siblings.findIndex((sibling) => sibling.id === id);
      const index = from >= 0 && from < slot ? slot - 1 : slot;
      if (from >= 0 && index === from) return null;
      const move: TreeReorder = { id, parent, index };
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
    for (const row of this.#visibleRows) {
      const bounds = row.measure();
      if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) continue;
      const node = this.#find(row.nodeId);
      if (!node?.children) return undefined;
      if (this.#dragId && this.#isWithin(node.id, this.#dragId)) return undefined;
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
      outline: target === null ? { width: 1, color: accentColor(0.85), offset: -1 } : undefined,
    });
    for (const [id, row] of this.#rows) row.dropTarget(target === id);
  }
}
