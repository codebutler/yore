// Retained Tree widget (#950).

import type { WidgetEventResponse } from "../../platform/renderer/types.ts";
import {
  listNavigationIndex,
  listNavigationKey,
  listPageSize,
  listViewportHeight,
} from "../list-navigation.ts";
import { signal } from "../reactive.ts";
import { Box } from "./box.ts";
import { Icon } from "./icon.ts";
import { Span } from "./span.ts";
import { type ContextPressSample, type DragSample, Widget, insets, accentColor } from "./widget.ts";

export interface TreeNode {
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  readonly count?: number;
  readonly children?: TreeNode[];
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
type KeyNavigationSample = Parameters<typeof listNavigationKey>[0];
type TreeContext = { kind: "branch" | "leaf" | "root"; id: string; x: number; y: number };

interface TreeRowActions {
  select(id: string): WidgetEventResponse;
  toggle(id: string): WidgetEventResponse | void;
  context(id: string, event: ContextPressSample): WidgetEventResponse;
  drag(id: string, event: DragSample): WidgetEventResponse | void;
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
  readonly #selected = signal(false);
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
      .onClick(() => this.actions.select(this.#node.id))
      .onContextPress((event) => this.actions.context(this.#node.id, event))
      .onDrag((event) => this.actions.drag(this.#node.id, event));
    this.#twisty
      .hover((style) => style.opacity(1))
      .onClick(() => this.actions.toggle(this.#node.id));
    this.children([this.#twisty, this.#nodeIcon, this.#label, this.#count]);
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
    this.#nodeIcon.name(node.icon?.replace(/^px-/, "") ?? "").hidden(node.icon === undefined);
    this.#label.text(node.label || "").weight(branch ? 600 : 400);
    this.#count
      .text(node.count === undefined ? "" : `(${node.count})`)
      .hidden(node.count === undefined);
  }

  dropTarget(value: boolean): void {
    this.paint({
      outline: value ? { width: 1, color: accentColor(0.85), offset: -1 } : undefined,
    });
  }
}

export class Tree extends Widget {
  #nodes: readonly TreeNode[] = [];
  #expanded = new Set<string>();
  #selected: string | null = null;
  #dndEnabled = false;
  #dragId: string | null = null;
  #rows = new Map<string, TreeRow>();
  #visibleRows: TreeRow[] = [];
  #selectCallbacks: Array<(id: string, kind: "branch" | "leaf") => void> = [];
  #toggleCallbacks: Array<(id: string, expanded: boolean) => void> = [];
  #contextCallbacks: Array<(detail: TreeContext) => void> = [];
  #moveCallbacks: Array<(sourceId: string, targetId: string | null) => void> = [];
  #keyCallbacks: Array<(key: string, preventDefault: () => void) => void> = [];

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
        let prevented = false;
        for (const callback of this.#keyCallbacks)
          callback(event.key, () => void (prevented = true));
        if (prevented) return { type: "prevent-default" };
        if (event.composing) return;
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
    this.#renderNodes(this.#nodes, 0, rows);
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
          select: (id) => this.#selectRow(id),
          toggle: (id) => this.#toggleTwisty(id),
          context: (id, event) => this.#contextRow(id, event),
          drag: (id, event) => this.#dragRow(id, event),
        });
        this.#rows.set(node.id, row);
      }
      row.update(node, depth, open, node.id === this.#selected, this.#dndEnabled);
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
