// Retained DockLayout widget (Wrench roadmap I6).

import {
  readPersistentValue,
  writePersistentValue,
} from "../../platform/renderer/persistent-storage.ts";
import type { Rect } from "../../platform/renderer/types.ts";
import {
  DOCK_GUIDE_SIZE,
  DOCK_MIN_PX,
  activatePanel,
  closePanel,
  dockPanel,
  dropRect,
  groupsIn,
  guidesAt,
  hasCenter,
  hitTest,
  isPanelVisible,
  nodeAt,
  parse,
  pathOfPanel,
  reconcile,
  reorderTab,
  resizeSplit,
  serialize,
  showPanel,
  type DockHitRects,
  type DockLayoutValue,
  type DockPath,
  type DockRect,
  type DockSide,
  type DockSplit,
  type DockTabs,
  type DockTree,
  type DropTarget,
} from "../dock-layout-model.ts";
import type { MenuItem } from "../menu.ts";
import { computed, effect, signal, untrack, type ReadSignal, type Signal } from "../reactive.ts";
import { createSplitDivider, type SplitDivider } from "../split-divider.ts";
import { Box } from "./box.ts";
import { DockPanelFrame, type DockPanelGrip } from "./dock-panel-frame.ts";
import { Icon } from "./icon.ts";
import { type Widget, accentColor, px, windowColor } from "./widget.ts";

export interface DockPanelSpec {
  readonly id: string;
  readonly title: string;
  readonly icon?: string;
  /** Built once, on the panel's first showing, then re-parented — never
   *  rebuilt — when the panel moves. */
  readonly content: () => Widget;
  /** Default true. */
  readonly closable?: boolean;
  readonly minWidth?: number;
  readonly minHeight?: number;
  /** Trailing header buttons; built once alongside the content. */
  readonly headerTools?: () => Widget[];
}

export interface DockLayoutOptions {
  /** Persist the arrangement under `yore-dock.<persistKey>`. */
  readonly persistKey?: string;
  readonly defaultLayout: DockLayoutValue;
}

interface PanelEntry {
  readonly spec: DockPanelSpec;
  /** The permanent host the content lives in; this is what moves. */
  readonly host: Box;
  tools: Widget[] | null;
  built: boolean;
}

interface SplitShell {
  readonly kind: "split";
  node: DockSplit;
  readonly widget: Box;
  readonly slots: Box[];
  readonly dividers: SplitDivider[];
  sizes: number[];
}

interface TabsShell {
  readonly kind: "tabs";
  node: DockTabs;
  readonly widget: DockPanelFrame;
}

interface CenterShell {
  readonly kind: "center";
  node: DockTree;
  readonly widget: Box;
}

type Shell = SplitShell | TabsShell | CenterShell;

interface DragState {
  readonly panel: string;
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly strip: Rect | null;
  phase: "armed" | "dragging" | "cancelled";
  rects: DockHitRects | null;
  target: DropTarget | null;
  releaseEscape: (() => void) | null;
}

const DRAG_THRESHOLD = 4;
const CENTER_MIN_PX = 120;
const GUIDE_ICON: Record<DockSide | "center", string> = {
  left: "arrow-left",
  right: "arrow-right",
  top: "arrow-up",
  bottom: "arrow-down",
  center: "dock",
};

function inside(rect: Rect, x: number, y: number, slack = 0): boolean {
  return (
    x >= rect.left - slack &&
    x <= rect.right + slack &&
    y >= rect.top - slack &&
    y <= rect.bottom + slack
  );
}

function toDockRect(rect: Rect): DockRect {
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

function targetKey(target: DropTarget): string {
  return target.kind === "group"
    ? `group:${target.groupPath.join(".")}:${target.zone}`
    : `${target.kind}:${target.side}`;
}

/** Visual Studio–style dockable panels around one fixed center.
 *
 *  The arrangement is a `DockLayoutValue` (`../dock-layout-model.ts`); this
 *  widget renders it and turns gestures into model operations. Panels are
 *  declared with `.panel()`, the center with `.center()`. A panel's content is
 *  built once and re-parented when it moves, so an editor or a canvas keeps
 *  its state across a re-dock. Reserved for IDE-class tool apps — an ordinary
 *  sidebar or master/detail pair is a `SplitView`. */
export class DockLayout extends Box {
  readonly #options: DockLayoutOptions;
  readonly #panels = new Map<string, PanelEntry>();
  readonly #centerSlot: Box;
  readonly #shellHost: Box;
  readonly #park: Box;
  readonly #guideLayer: Box;
  readonly #tint: Box;
  readonly #ghost: Box;
  readonly #guideButtons = new Map<string, Box>();
  readonly #own: Signal<DockLayoutValue>;
  #bound: Signal<DockLayoutValue> | null = null;
  #loaded: DockLayoutValue;
  #pristine = true;
  #shells = new Map<DockTree, Shell>();
  #onLayoutChange: ((value: DockLayoutValue) => void) | null = null;
  #drag: DragState | null = null;
  #rendered: DockLayoutValue | null = null;

  constructor(options: DockLayoutOptions) {
    super();
    this.#options = options;
    this.#loaded = options.persistKey
      ? parse(readPersistentValue(`yore-dock.${options.persistKey}`), options.defaultLayout)
      : options.defaultLayout;
    // Nothing is registered yet, so nothing renders yet: each `.panel()` call
    // re-derives the arrangement from the persisted blob.
    this.#own = signal(reconcile(this.#loaded, [], options.defaultLayout));

    this.relative().flexCol().items("stretch").minW(0).minH(0);
    this.#shellHost = new Box().flexCol().items("stretch").grow().minW(0).minH(0);
    this.#centerSlot = new Box().flexCol().items("stretch").grow().minW(0).minH(0);
    this.#park = new Box().hidden();
    this.#tint = new Box().absolute().bg(accentColor(0.22)).border(accentColor(0.7)).hidden();
    this.#ghost = new Box()
      .absolute()
      .w(120)
      .h(72)
      .border(accentColor(0.9), 2, "dashed")
      .bg(accentColor(0.08))
      .hidden();
    this.#guideLayer = new Box()
      .absolute()
      .inset(0)
      .noPointer()
      .z(20)
      .ariaHidden()
      .hidden()
      .children([this.#tint, this.#ghost]);
    this.children([this.#shellHost, this.#park, this.#guideLayer]);

    this.own(effect(() => this.#renderTracked(this.#own)));
    this.own(() => this.#endDrag());
    this.own(() => {
      for (const entry of this.#panels.values()) {
        entry.host.dispose();
        for (const tool of entry.tools ?? []) tool.dispose();
      }
    });
  }

  // ── Declaration ───────────────────────────────────────────────────────────

  panel(spec: DockPanelSpec): this {
    if (this.#panels.has(spec.id)) throw new Error(`duplicate dock panel "${spec.id}"`);
    this.#panels.set(spec.id, {
      spec,
      host: new Box().absolute().inset(0).flexCol().items("stretch").minW(0).minH(0),
      tools: null,
      built: false,
    });
    this.#reconcile();
    return this;
  }

  center(widget: Widget): this {
    this.#centerSlot.clearChildren();
    this.#centerSlot.child(widget);
    return this;
  }

  /** Let the app own the arrangement (per-mode layouts). The bound signal
   *  replaces the internal one; persistence still follows `persistKey`. */
  bindLayout(source: Signal<DockLayoutValue>): this {
    this.#bound = source;
    this.#reconcile();
    this.own(effect(() => this.#renderTracked(source)));
    return this;
  }

  onLayoutChange(handler: (value: DockLayoutValue) => void): this {
    this.#onLayoutChange = handler;
    return this;
  }

  // ── Commands ──────────────────────────────────────────────────────────────

  show(id: string): this {
    return this.#apply((value) => showPanel(value, id, this.#options.defaultLayout));
  }

  close(id: string): this {
    return this.#apply((value) => closePanel(value, id));
  }

  toggle(id: string): this {
    return isPanelVisible(this.value(), id) ? this.close(id) : this.show(id);
  }

  activatePanel(id: string): this {
    return this.#apply((value) => activatePanel(value, id));
  }

  reset(): this {
    return this.#apply(() =>
      reconcile(this.#options.defaultLayout, [...this.#panels.keys()], this.#options.defaultLayout),
    );
  }

  value(): DockLayoutValue {
    return untrack(() => this.#signal().get());
  }

  isVisible(id: string): ReadSignal<boolean> {
    return computed(() => isPanelVisible(this.#signal().get(), id));
  }

  /** Ready-made "View" entries: one checkable row per panel, then Reset. */
  viewMenuItems(): MenuItem[] {
    const value = this.value();
    const rows: MenuItem[] = [...this.#panels.values()].map(({ spec }) => ({
      label: spec.title,
      indicator: "check",
      current: isPanelVisible(value, spec.id),
      action: () => this.toggle(spec.id),
    }));
    return [...rows, { separator: true }, { label: "Reset Layout", action: () => this.reset() }];
  }

  // ── Value plumbing ────────────────────────────────────────────────────────

  #signal(): Signal<DockLayoutValue> {
    return this.#bound ?? this.#own;
  }

  /** Until the user changes something, the arrangement is re-derived from the
   *  persisted blob each time a panel registers — reconciling against a
   *  half-registered set would drop the positions of panels not declared yet. */
  #reconcile(): void {
    const ids = [...this.#panels.keys()];
    const base = this.#pristine && !this.#bound ? this.#loaded : this.value();
    const next = reconcile(base, ids, this.#options.defaultLayout);
    if (next !== this.value()) this.#signal().set(next);
  }

  #apply(change: (value: DockLayoutValue) => DockLayoutValue): this {
    const before = this.value();
    const next = change(before);
    if (next === before) return this;
    this.#commit(next);
    return this;
  }

  #commit(next: DockLayoutValue): void {
    this.#pristine = false;
    this.#signal().set(next);
    if (this.#options.persistKey) {
      writePersistentValue(`yore-dock.${this.#options.persistKey}`, serialize(next));
    }
    this.#onLayoutChange?.(next);
  }

  // ── Rendering ─────────────────────────────────────────────────────────────

  /** Only the layout value is a dependency: building a panel's content must
   *  not subscribe the render to whatever signals that content reads. */
  #renderTracked(source: ReadSignal<DockLayoutValue>): void {
    const value = source.get();
    if (source === this.#signal()) untrack(() => this.#render(value));
  }

  #render(value: DockLayoutValue): void {
    if (value === this.#rendered) return;
    this.#rendered = value;
    const previous = this.#shells;
    const next = new Map<DockTree, Shell>();
    // Two phases, because the DOM renderer can only move an element with its
    // state intact (scroll offset, focus, a canvas) when BOTH ends are already
    // in the document. Phase 1 builds the new shell empty and attaches it;
    // after a flush it is live, and phase 2 moves the retained widgets in.
    const moves: (() => void)[] = [];
    const fresh = new Set<Shell>();
    const root = this.#build(value.root, previous, next, new Set(), moves, fresh);
    if (root.widget.parent !== this.#shellHost) {
      if (fresh.has(root)) this.#shellHost.child(root.widget);
      else moves.push(() => this.#shellHost.child(root.widget));
    }
    if (moves.length) {
      this.flush();
      for (const move of moves) move();
    }

    // A closed panel's content is parked (hidden, alive) before the frame
    // that held it is disposed.
    for (const entry of this.#panels.values()) {
      if (entry.built && !isPanelVisible(value, entry.spec.id) && entry.host.parent !== this.#park)
        this.#park.child(entry.host);
    }
    const kept = new Set(next.values());
    for (const shell of previous.values()) {
      if (kept.has(shell)) continue;
      if (shell.kind === "tabs") shell.widget.releaseTools();
      if (shell.kind !== "center") shell.widget.dispose();
    }
    this.#shells = next;
  }

  /** Reuse order: the same node object (an untouched subtree, kept whole);
   *  then a live shell of the same shape — a frame over the same panels, a
   *  split over the same child widgets — so an activated tab or a resized
   *  split is adopted in place; only then a new shell, into which retained
   *  children are MOVED. */
  #build(
    node: DockTree,
    previous: Map<DockTree, Shell>,
    next: Map<DockTree, Shell>,
    claimed: Set<Shell>,
    moves: (() => void)[],
    fresh: Set<Shell>,
  ): Shell {
    const cached = previous.get(node);
    if (cached && !claimed.has(cached)) {
      this.#keep(cached, previous, next, claimed);
      return cached;
    }
    let shell: Shell | undefined;
    if (node.kind === "center") {
      shell = { kind: "center", node, widget: this.#centerSlot };
    } else if (node.kind === "tabs") {
      const panels = node.panels.join("\u0000");
      for (const candidate of previous.values()) {
        if (candidate.kind !== "tabs" || claimed.has(candidate)) continue;
        if (candidate.node.panels.join("\u0000") !== panels) continue;
        candidate.node = node;
        if (node.active !== candidate.widget.activePanel()) {
          const entry = this.#entry(node.active);
          if (entry) candidate.widget.setItemTools(node.active, entry.tools ?? []);
        }
        candidate.widget.setActivePanel(node.active);
        this.#syncPanes(candidate.widget, node.panels);
        shell = candidate;
        break;
      }
      if (!shell) {
        const frame = this.#buildFrame(node);
        shell = { kind: "tabs", node, widget: frame };
        fresh.add(shell);
        moves.push(() => this.#syncPanes(frame, node.panels));
      }
    } else {
      const children = node.children.map((child) =>
        this.#build(child, previous, next, claimed, moves, fresh),
      );
      for (const candidate of previous.values()) {
        if (candidate.kind !== "split" || claimed.has(candidate)) continue;
        if (candidate.node.axis !== node.axis || candidate.slots.length !== children.length)
          continue;
        if (!candidate.slots.every((slot, i) => children[i]!.widget.parent === slot)) continue;
        candidate.node = node;
        candidate.sizes = [...node.sizes];
        this.#applySizes(candidate, node);
        shell = candidate;
        break;
      }
      if (!shell) {
        shell = this.#buildSplit(node, children, moves, fresh);
        fresh.add(shell);
      }
    }
    claimed.add(shell);
    next.set(node, shell);
    return shell;
  }

  /** A cached subtree is identical all the way down: carry it over whole. */
  #keep(
    shell: Shell,
    previous: Map<DockTree, Shell>,
    next: Map<DockTree, Shell>,
    claimed: Set<Shell>,
  ): void {
    claimed.add(shell);
    next.set(shell.node, shell);
    if (shell.node.kind !== "split") return;
    for (const child of shell.node.children) {
      const childShell = previous.get(child);
      if (childShell) this.#keep(childShell, previous, next, claimed);
    }
  }

  #entry(id: string): PanelEntry | undefined {
    const entry = this.#panels.get(id);
    if (entry && !entry.built) {
      entry.built = true;
      entry.host.child(entry.spec.content());
      entry.tools = entry.spec.headerTools?.() ?? [];
    }
    return entry;
  }

  #buildFrame(node: DockTabs): DockPanelFrame {
    const items = node.panels.map((id) => {
      const spec = this.#panels.get(id)?.spec;
      // Tools are only materialized with the content, on first showing.
      const entry = id === node.active ? this.#entry(id) : this.#panels.get(id);
      return {
        id,
        title: spec?.title ?? id,
        icon: spec?.icon,
        closable: spec?.closable,
        tools: entry?.tools ?? [],
      };
    });
    const frame = new DockPanelFrame(items, node.active)
      .onActivate((panel) => {
        const entry = this.#entry(panel);
        if (entry) frame.setItemTools(panel, entry.tools ?? []);
        this.#syncPanes(frame, node.panels);
        this.#apply((value) => activatePanel(value, panel));
      })
      .onClose((panel) => this.close(panel))
      .onReorder((panel, index) => {
        const path = pathOfPanel(this.value().root, panel);
        if (path) this.#apply((value) => reorderTab(value, path, panel, index));
      })
      .onGrip((sample) => this.#onGrip(sample));
    // The panels' content is adopted in the render's second phase.
    return frame;
  }

  /** Inactive panes stay laid out but invisible, so a scrolled list or a
   *  half-typed field is still there when its tab comes back. */
  #syncPanes(frame: DockPanelFrame, panels: readonly string[]): void {
    for (const id of panels) {
      const entry = this.#panels.get(id);
      if (!entry?.built) continue;
      if (entry.host.parent !== frame.body) frame.body.child(entry.host);
      const showing = id === frame.activePanel();
      entry.host
        .visibility(showing ? "visible" : "hidden")
        .pointerEvents(showing ? "auto" : "none");
    }
  }

  #buildSplit(
    node: DockSplit,
    children: readonly Shell[],
    moves: (() => void)[],
    fresh: Set<Shell>,
  ): SplitShell {
    const widget = new Box().grow().minW(0).minH(0);
    if (node.axis === "x") widget.flexRow().items("stretch");
    else widget.flexCol().items("stretch");
    const shell: SplitShell = {
      kind: "split",
      node,
      widget,
      slots: [],
      dividers: [],
      sizes: [...node.sizes],
    };
    const parts: Widget[] = [];
    children.forEach((child, index) => {
      const slot = new Box().flexCol().items("stretch").minW(0).minH(0);
      // A shell built this render has no state to lose; a retained one moves
      // only once its slot is live.
      if (fresh.has(child)) slot.child(child.widget);
      else moves.push(() => slot.child(child.widget));
      shell.slots.push(slot);
      if (index > 0) {
        const divider = this.#buildDivider(shell, index - 1);
        shell.dividers.push(divider);
        parts.push(divider.handle);
      }
      parts.push(slot);
    });
    widget.children(parts);
    this.#applySizes(shell, node);
    return shell;
  }

  #applySizes(shell: SplitShell, node: DockSplit): void {
    const centered = node.children.some(hasCenter);
    const total = shell.sizes.reduce((sum, size) => sum + size, 0) || 1;
    shell.slots.forEach((slot, index) => {
      const size = shell.sizes[index]!;
      if (centered && hasCenter(node.children[index]!)) {
        slot.layout({ grow: 1, shrink: 1, basis: px(0) });
      } else if (centered) {
        slot.layout({
          grow: 0,
          shrink: 0,
          basis: px(size),
          ...(node.axis === "x" ? { width: px(size) } : { height: px(size) }),
        });
      } else {
        slot.layout({ grow: (size / total) * 100, shrink: 1, basis: px(0) });
      }
    });
    shell.dividers.forEach((divider, index) => {
      const before = node.children[index]!;
      const after = node.children[index + 1]!;
      // A center-bearing split stores the center child as the sentinel weight
      // 1 and every other child in pixels. When the center sits before this
      // divider, the separator's position is the following fixed child's size.
      const now =
        centered && hasCenter(before) && !hasCenter(after)
          ? shell.sizes[index + 1]!
          : shell.sizes[index]!;
      divider.value(Math.round(now), 0, undefined);
    });
  }

  #minExtent(node: DockTree, axis: "x" | "y"): number {
    if (node.kind === "center") return CENTER_MIN_PX;
    if (node.kind === "tabs") {
      const declared = node.panels.map((id) => {
        const spec = this.#panels.get(id)?.spec;
        return (axis === "x" ? spec?.minWidth : spec?.minHeight) ?? 0;
      });
      return Math.max(DOCK_MIN_PX, ...declared);
    }
    const parts = node.children.map((child) => this.#minExtent(child, axis));
    return node.axis === axis ? parts.reduce((sum, part) => sum + part, 0) : Math.max(...parts);
  }

  /** Divider `index` sits between slots `index` and `index + 1`. A drag moves
   *  the live slots only; the model hears about it once, on release. */
  #buildDivider(shell: SplitShell, index: number): SplitDivider {
    let startA = 0;
    let startB = 0;
    let startSizes: number[] = [];
    const extent = (slot: Box) => {
      const rect = slot.measure();
      return shell.node.axis === "x" ? rect.width : rect.height;
    };
    const begin = () => {
      startA = extent(shell.slots[index]!);
      startB = extent(shell.slots[index + 1]!);
      startSizes = [...shell.sizes];
    };
    const move = (delta: number) => {
      const node = shell.node;
      const a = node.children[index]!;
      const b = node.children[index + 1]!;
      const pair = startA + startB;
      if (pair <= 0) return;
      const minA = Math.min(this.#minExtent(a, node.axis), pair / 2);
      const minB = Math.min(this.#minExtent(b, node.axis), pair / 2);
      const nextA = Math.min(pair - minB, Math.max(minA, startA + delta));
      const nextB = pair - nextA;
      const sizes = [...startSizes];
      if (node.children.some(hasCenter)) {
        if (!hasCenter(a)) sizes[index] = Math.round(nextA);
        if (!hasCenter(b)) sizes[index + 1] = Math.round(nextB);
      } else {
        const weight = startSizes[index]! + startSizes[index + 1]!;
        sizes[index] = (weight * nextA) / pair;
        sizes[index + 1] = (weight * nextB) / pair;
      }
      shell.sizes = sizes;
      this.#applySizes(shell, node);
    };
    return createSplitDivider({
      axis: shell.node.axis,
      color: accentColor(0.3),
      hoverColor: accentColor(0.6),
      label: "Resize panels",
      onDragStart: begin,
      onDragMove: move,
      onDragCancel: () => {
        shell.sizes = [...startSizes];
        this.#applySizes(shell, shell.node);
      },
      onKey: (key, big) => {
        begin();
        const stride = big ? 80 : 8;
        const split = shell.node;
        const before = split.children[index]!;
        const after = split.children[index + 1]!;
        // valueNow is the fixed child after a leading center, while a positive
        // delta grows the leading child. Flip the key so ArrowRight/End raise
        // the announced size and ArrowLeft/Home lower it.
        const reportsFollowing =
          split.children.some(hasCenter) && hasCenter(before) && !hasCenter(after);
        const step =
          key === "lower" ? -stride : key === "upper" ? stride : key === "home" ? -1e6 : 1e6;
        move(reportsFollowing ? -step : step);
      },
      onCommit: () => {
        const path = this.#pathOf(shell.node);
        if (path) this.#apply((value) => resizeSplit(value, path, shell.sizes));
      },
    });
  }

  #pathOf(target: DockTree): DockPath | null {
    const find = (node: DockTree, path: number[]): DockPath | null => {
      if (node === target) return path;
      if (node.kind !== "split") return null;
      for (let i = 0; i < node.children.length; i++) {
        const found = find(node.children[i]!, [...path, i]);
        if (found) return found;
      }
      return null;
    };
    return find(this.value().root, []);
  }

  // ── Drag to dock ──────────────────────────────────────────────────────────

  #onGrip(sample: DockPanelGrip): void {
    if (sample.phase === "down") {
      this.#endDrag();
      let strip: Rect | null = null;
      if (sample.fromTab) {
        const path = pathOfPanel(this.value().root, sample.panel);
        const node = path ? nodeAt(this.value().root, path) : null;
        const shell = node ? this.#shells.get(node) : undefined;
        if (shell?.kind === "tabs") strip = shell.widget.headerRect();
      }
      this.#drag = {
        panel: sample.panel,
        pointerId: sample.pointerId,
        startX: sample.x,
        startY: sample.y,
        strip,
        phase: "armed",
        rects: null,
        target: null,
        releaseEscape: null,
      };
      return;
    }
    const drag = this.#drag;
    if (!drag || drag.pointerId !== sample.pointerId) return;
    if (sample.phase === "cancel") return this.#endDrag();

    if (drag.phase === "armed") {
      const far = Math.hypot(sample.x - drag.startX, sample.y - drag.startY) >= DRAG_THRESHOLD;
      // A tab reorders inside its own strip; the dock drag lifts on the way out.
      const lifted = far && !(drag.strip && inside(drag.strip, sample.x, sample.y, 2));
      if (lifted && sample.phase === "move") this.#beginDrag(drag);
    }
    if (drag.phase === "dragging") this.#trackDrag(drag, sample.x, sample.y);

    if (sample.phase === "up") {
      const target = drag.phase === "dragging" ? drag.target : null;
      const panel = drag.panel;
      this.#endDrag();
      if (target) this.#apply((value) => dockPanel(value, panel, target));
    }
  }

  #beginDrag(drag: DragState): void {
    drag.phase = "dragging";
    const root = this.value().root;
    drag.rects = {
      bounds: toDockRect(this.measure()),
      center: toDockRect(this.#centerSlot.measure()),
      groups: groupsIn(root).flatMap(({ path, group }) => {
        const shell = this.#shells.get(group);
        return shell ? [{ path, rect: toDockRect(shell.widget.measure()) }] : [];
      }),
    };
    this.#guideLayer.hidden(false);
    this.#ghost.hidden(false);
    if (this.environment) {
      drag.releaseEscape = this.environment.services.keyboard.push(
        "dock-drag",
        (event) => {
          if (event.kind !== "down" || event.key !== "Escape") return;
          if (this.#drag === drag) {
            drag.phase = "cancelled";
            drag.target = null;
            this.#hideGuides();
          }
          return true;
        },
        { tier: "transient" },
      );
    }
  }

  #trackDrag(drag: DragState, x: number, y: number): void {
    const rects = drag.rects;
    if (!rects) return;
    const ownStrip = drag.strip !== null && inside(drag.strip, x, y, 2);
    const guides = ownStrip ? [] : guidesAt(rects, x, y);
    drag.target = ownStrip ? null : hitTest(rects, x, y);
    const originX = rects.bounds.left;
    const originY = rects.bounds.top;

    const wanted = new Set<string>();
    for (const guide of guides) {
      const key = targetKey(guide.target);
      wanted.add(key);
      let button = this.#guideButtons.get(key);
      if (!button) {
        const zone = guide.target.kind === "group" ? guide.target.zone : guide.target.side;
        button = new Box()
          .absolute()
          .w(DOCK_GUIDE_SIZE)
          .h(DOCK_GUIDE_SIZE)
          .flexRow()
          .justify("center")
          .rounded(3)
          .border(accentColor(0.8))
          .shadow(accentColor(0.35), 0, 1, 4)
          .child(new Icon(GUIDE_ICON[zone]).w(16).h(16));
        this.#guideButtons.set(key, button);
        this.#guideLayer.child(button);
      }
      const hot = drag.target !== null && targetKey(drag.target) === key;
      button
        .left(guide.rect.left - originX)
        .top(guide.rect.top - originY)
        .bg(hot ? accentColor(0.55) : windowColor())
        .hidden(false);
    }
    for (const [key, button] of this.#guideButtons) if (!wanted.has(key)) button.hidden();

    const area = drag.target ? dropRect(rects, drag.target) : null;
    if (area) {
      this.#tint
        .left(area.left - originX)
        .top(area.top - originY)
        .w(area.width)
        .h(area.height)
        .hidden(false);
    } else this.#tint.hidden();
    this.#ghost.left(x - originX + 10).top(y - originY + 10);
  }

  #hideGuides(): void {
    this.#guideLayer.hidden();
    this.#tint.hidden();
    this.#ghost.hidden();
    for (const button of this.#guideButtons.values()) button.dispose();
    this.#guideButtons.clear();
  }

  #endDrag(): void {
    const drag = this.#drag;
    if (!drag) return;
    this.#drag = null;
    drag.releaseEscape?.();
    this.#hideGuides();
  }
}
