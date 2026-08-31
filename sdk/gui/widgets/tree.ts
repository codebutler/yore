// Retained Tree widget (#950).

import type { RetainedEventResponse } from "../../platform/renderer/types.ts";
import { signal } from "../reactive.ts";
import { RBox } from "./box.ts";
import { RIcon } from "./icon.ts";
import { RSpan } from "./span.ts";
import { type ContextPressSample, type DragSample, RWidget, insets, rAccent } from "./widget.ts";

export interface RTreeNode {
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  readonly count?: number;
  readonly children?: RTreeNode[];
}

export type TreeNode = RTreeNode;

export function treeBranchIds(nodes: readonly RTreeNode[]): string[] {
  const result: string[] = [];
  for (const node of nodes) {
    if (!node.children) continue;
    result.push(node.id, ...treeBranchIds(node.children));
  }
  return result;
}

type RTreeDropTarget = string | null | undefined;
type RTreeContext = { kind: "branch" | "leaf" | "root"; id: string; x: number; y: number };

interface RTreeRowActions {
  select(id: string): RetainedEventResponse;
  toggle(id: string): RetainedEventResponse | void;
  context(id: string, event: ContextPressSample): RetainedEventResponse;
  drag(id: string, event: DragSample): RetainedEventResponse | void;
}

class RTreeRow extends RBox {
  readonly #twisty = new RIcon("").w(14).h(14).flexNone().opacity(0.7);
  readonly #nodeIcon = new RIcon("").w(16).h(16).flexNone();
  readonly #label = new RSpan().grow().minW(0).ellipsis();
  readonly #count = new RSpan()
    .opacity(0.55)
    .size(12)
    .tabularNums()
    .flexNone()
    .layout({ margin: insets(0, 0, 0, 2) });
  readonly #selected = signal(false);
  #node: RTreeNode;

  constructor(
    node: RTreeNode,
    private readonly actions: RTreeRowActions,
  ) {
    super();
    this.#node = node;
    this.flexRow()
      .gap(4)
      .padY(1)
      .padR(4)
      .cursor("pointer")
      .hover((style) => style.bg(rAccent(0.08)))
      .selected(this.#selected, (style) => style.bg(rAccent(0.22)))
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

  update(node: RTreeNode, depth: number, expanded: boolean, selected: boolean, dnd: boolean): void {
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
      outline: value ? { width: 1, color: rAccent(0.85), offset: -1 } : undefined,
    });
  }
}

export class RTree extends RWidget {
  #nodes: readonly RTreeNode[] = [];
  #expanded = new Set<string>();
  #selected: string | null = null;
  #dndEnabled = false;
  #dragId: string | null = null;
  #rows = new Map<string, RTreeRow>();
  #visibleRows: RTreeRow[] = [];
  #selectCallbacks: Array<(id: string, kind: "branch" | "leaf") => void> = [];
  #toggleCallbacks: Array<(id: string, expanded: boolean) => void> = [];
  #contextCallbacks: Array<(detail: RTreeContext) => void> = [];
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
        return prevented ? { type: "prevent-default" } : undefined;
      });
    this.own(() => {
      for (const row of this.#rows.values()) row.dispose();
      this.#rows.clear();
    });
  }

  nodes(value: readonly RTreeNode[]): this {
    this.#nodes = value;
    this.#render();
    return this;
  }

  expanded(value: Iterable<string>): this {
    this.#expanded = new Set(value);
    this.#render();
    return this;
  }

  value(value: string | null): this {
    this.#selected = value;
    this.#render();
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

  onContext(callback: (detail: RTreeContext) => void): this {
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
    const visit = (nodes: readonly RTreeNode[]): void => {
      for (const node of nodes) {
        if (known.has(node.id)) throw new Error(`duplicate tree node id: ${node.id}`);
        known.add(node.id);
        if (node.children) visit(node.children);
      }
    };
    visit(this.#nodes);
    const rows: RTreeRow[] = [];
    this.#renderNodes(this.#nodes, 0, rows);
    this.#visibleRows = rows;
    this.replaceChildren(rows);
    for (const [id, row] of this.#rows) {
      if (known.has(id)) continue;
      row.dispose();
      this.#rows.delete(id);
    }
  }

  #renderNodes(nodes: readonly RTreeNode[], depth: number, rows: RTreeRow[]): void {
    for (const node of nodes) {
      const branch = node.children !== undefined;
      const open = branch && this.#expanded.has(node.id);
      let row = this.#rows.get(node.id);
      if (!row) {
        row = new RTreeRow(node, {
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

  #find(id: string, nodes: readonly RTreeNode[] = this.#nodes): RTreeNode | null {
    for (const node of nodes) {
      if (node.id === id) return node;
      if (node.children) {
        const found = this.#find(id, node.children);
        if (found) return found;
      }
    }
    return null;
  }

  #selectRow(id: string): RetainedEventResponse {
    const node = this.#find(id);
    if (!node) return { type: "consume" };
    const branch = node.children !== undefined;
    this.value(id);
    for (const callback of this.#selectCallbacks) callback(id, branch ? "branch" : "leaf");
    if (branch && !this.#expanded.has(id)) this.#toggle(node);
    return { type: "consume" };
  }

  #toggleTwisty(id: string): RetainedEventResponse | void {
    const node = this.#find(id);
    if (!node?.children) return;
    this.#toggle(node);
    return { type: "consume" };
  }

  #toggle(node: RTreeNode): void {
    const expanded = !this.#expanded.has(node.id);
    if (expanded) this.#expanded.add(node.id);
    else this.#expanded.delete(node.id);
    this.#render();
    for (const callback of this.#toggleCallbacks) callback(node.id, expanded);
  }

  #contextRow(id: string, event: ContextPressSample): RetainedEventResponse {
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

  #dragRow(id: string, event: DragSample): RetainedEventResponse | void {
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

  #dropTargetAt(x: number, y: number): RTreeDropTarget {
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

  #containsId(nodes: readonly RTreeNode[], id: string): boolean {
    for (const node of nodes) {
      if (node.id === id) return true;
      if (node.children && this.#containsId(node.children, id)) return true;
    }
    return false;
  }

  #showDrop(target: RTreeDropTarget): void {
    this.paint({
      outline: target === null ? { width: 1, color: rAccent(0.85), offset: -1 } : undefined,
    });
    for (const [id, row] of this.#rows) row.dropTarget(target === id);
  }
}
