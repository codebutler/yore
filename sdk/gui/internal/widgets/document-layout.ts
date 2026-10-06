// Retained DocumentLayout widget: document tabs in a grid of groups.
//
// The arrangement is a `DocumentLayoutValue` (../document-layout-model.ts):
// splits over tab groups, one of them focused. This widget renders it — one
// DocumentGroupFrame per group, split shells from ../split-shell.ts — and
// turns gestures (a tab drag, the tab menu, commands) into model operations.
//
// Contract:
//   - The app owns the tab records (`bindTabs`) and every close (`onClose` is
//     a REQUEST). The layout owns where each tab sits.
//   - `bindActive` is the focused group's active tab. The layout writes it on
//     every change; the app writing an id activates that tab wherever it sits
//     and focuses its group; the app writing null (or an id the layout does
//     not have) gets the layout's own answer back. So closing the active tab
//     of a split group activates a neighbour in that group.
//   - Each tab's pane is built once, on its first showing, in a permanent
//     host keyed by tab id. Moving a tab between groups moves the host — the
//     same live widget — never rebuilds it; inactive panes are hidden, not
//     disposed; a pane is disposed when its id leaves `bindTabs`.
//   - Inside the window, tabs only ever drop into this layout's own groups.
//
// `localStorage["yore.docLayout.dragDebug"]="1"` traces each drag
// (`[doc-layout-drag]`): arm, lift, every target change, the drop, cancels.

import { flagLog } from "../../../platform/perf-debug.ts";
import {
  computed,
  effect,
  root,
  signal,
  untrack,
  type ReadSignal,
  type Signal,
} from "../../../std/signal.ts";
import { openContextMenu, type MenuItem } from "../../menu.ts";
import {
  activateTab,
  documentLayout,
  effectiveTarget,
  focusGroup,
  focusedGroup,
  groupsIn,
  moveTab,
  neighbourGroup,
  previewRect,
  reconcile,
  regionAt,
  resizeAt,
  splitTab,
  tabsIn,
  DOC_SIZE_POLICY,
  type DocDirection,
  type DocDropTarget,
  type DocGroup,
  type DocGroupRects,
  type DocSide,
  type DocTree,
  type DocumentLayoutValue,
} from "../document-layout-model.ts";
import { Z_BANDS } from "../floating-layer.ts";
import {
  adoptSplitShell,
  createSplitShell,
  type SplitShell,
  type SplitShellOptions,
} from "../split-shell.ts";
import { findPath, isSplit, type SplitPath } from "../split-tree.ts";
import { Box } from "./box.ts";
import { DocumentGroupFrame, type DocumentGroupGrip } from "./document-group-frame.ts";
import { readTabTitle } from "./document-tab-row.ts";
import type { DocumentTab } from "./document-tabs.ts";
import { Label } from "./label.ts";
import { Surface } from "./surface.ts";
import { type Widget, accentColor, buttonColor, foregroundColor } from "./widget.ts";

export const DOC_LAYOUT_DRAG_DEBUG = "yore.docLayout.dragDebug";
const dbg = (...values: unknown[]) => flagLog(DOC_LAYOUT_DRAG_DEBUG, "doc-layout-drag", ...values);

const DRAG_THRESHOLD = 4;

export interface DocumentLayoutOptions {
  /** The shared drag key: layouts with one key accept each other's tabs
   *  (across windows). Omit to keep tabs inside this layout. */
  readonly key?: string;
}

/** One group, for menus and commands. `label` is "Group N" by position. */
export interface DocumentLayoutGroup {
  readonly id: string;
  readonly label: string;
  readonly tabs: readonly string[];
}

interface PaneEntry {
  /** The permanent home of the tab's pane; this is what moves. */
  readonly host: Box;
  content: Widget | null;
  dispose: (() => void) | null;
}

interface GroupEntry<T extends DocumentTab> {
  readonly frame: DocumentGroupFrame<T>;
  readonly tabs: Signal<readonly T[]>;
  readonly active: Signal<string | null>;
  readonly strong: Signal<boolean>;
  readonly label: Signal<string>;
}

interface DragState {
  readonly tab: string;
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  phase: "armed" | "dragging" | "cancelled";
  rects: DocGroupRects[];
  target: DocDropTarget | null;
  releaseEscape: (() => void) | null;
}

interface DragOverlay {
  readonly surface: Surface;
  readonly tint: Box;
  readonly ghost: Box;
}

export class DocumentLayout<T extends DocumentTab = DocumentTab> extends Box {
  readonly #options: DocumentLayoutOptions;
  readonly #shellHost: Box;
  readonly #value = signal<DocumentLayoutValue>(documentLayout());
  #tabs: ReadSignal<readonly T[]> = { get: () => [] };
  #active: Signal<string | null> | null = null;
  #factory: ((tab: T) => Widget) | null = null;
  readonly #panes = new Map<string, PaneEntry>();
  readonly #groups = new Map<string, GroupEntry<T>>();
  #splitShells = new Map<DocTree, SplitShell<DocGroup>>();
  #empty: Widget | null = null;
  #trailing: Widget | null = null;
  #hadTabs = false;
  #onClose: ((id: string) => void) | null = null;
  #onEmpty: (() => void) | null = null;
  readonly #onActivate: ((id: string) => void)[] = [];
  #tabMenuItems: ((id: string) => readonly MenuItem[]) | null = null;
  #drag: DragState | null = null;
  #overlay: DragOverlay | null = null;
  #groupList!: ReadSignal<readonly DocumentLayoutGroup[]>;

  readonly #splitShell: SplitShellOptions<DocGroup> = {
    policy: DOC_SIZE_POLICY,
    label: "Resize groups",
    minExtent: (node, axis) => this.#minExtent(node, axis),
    onCommit: (shell) => {
      const path = this.#pathOf(shell.node);
      if (path) this.#apply((value) => resizeAt(value, path, shell.sizes));
    },
  };

  constructor(options: DocumentLayoutOptions = {}) {
    super();
    this.#options = options;
    this.flexCol().minW(0).minH(0);
    this.#shellHost = new Box().flexCol().items("stretch").grow().minW(0).minH(0);
    this.child(this.#shellHost);
    root((dispose) => {
      this.own(dispose);
      this.#groupList = computed(() =>
        groupsIn(this.#value.get().root).map((group, index) => ({
          id: group.id,
          label: `Group ${index + 1}`,
          tabs: group.tabs,
        })),
      );
    });
    this.#render();
    this.own(() => this.#endDrag());
    this.own(() => {
      for (const entry of this.#panes.values()) this.#disposePane(entry);
      this.#panes.clear();
    });
  }

  /** The drag key this layout was made with. */
  get key(): string | undefined {
    return this.#options.key;
  }

  // ── Declaration ───────────────────────────────────────────────────────────

  /** The app-owned tab records, in any order; reuse item references so rows
   *  are retained. Where each tab sits is the layout's. */
  bindTabs(source: ReadSignal<readonly T[]>): this {
    this.#tabs = source;
    this.own(
      effect(() => {
        const tabs = source.get();
        untrack(() => this.#syncTabs(tabs));
      }),
    );
    return this;
  }

  /** The focused group's active tab (see the contract above). */
  bindActive(source: Signal<string | null>): this {
    this.#active = source;
    this.own(
      effect(() => {
        const id = source.get();
        untrack(() => this.#fromApp(id));
      }),
    );
    return this;
  }

  /** Build a tab's pane. Called once per tab id, on its first showing. */
  pane(factory: (tab: T) => Widget): this {
    this.#factory = factory;
    this.#render();
    return this;
  }

  /** Shown in the pane area while there are no tabs. */
  emptyState(widget: Widget): this {
    this.#empty?.dispose();
    this.#empty = widget.absolute().inset(0);
    this.#render();
    return this;
  }

  /** A widget pinned at the end of the focused group's strip (Terminal's "+"). */
  trailing(widget?: Widget): this {
    if (this.#trailing && this.#trailing !== widget) {
      for (const entry of this.#groups.values()) entry.frame.trailing(null);
      this.#trailing.dispose();
    }
    this.#trailing = widget ?? null;
    this.#render();
    return this;
  }

  /** A close REQUEST — the layout never removes a tab itself. */
  onClose(handler: (id: string) => void): this {
    this.#onClose = handler;
    return this;
  }

  /** The last tab left the layout. */
  onEmpty(handler: () => void): this {
    this.#onEmpty = handler;
    return this;
  }

  /** The user activated a tab (press, drag, menu, command) — fired after its
   *  pane is shown, the moment it can measure and focus itself. */
  onActivate(handler: (id: string) => void): this {
    this.#onActivate.push(handler);
    return this;
  }

  /** Rows the app adds to a tab's right-click menu, after the layout's own. */
  tabMenuItems(fn: (id: string) => readonly MenuItem[]): this {
    this.#tabMenuItems = fn;
    return this;
  }

  // ── Reads + commands ──────────────────────────────────────────────────────

  value(): DocumentLayoutValue {
    return untrack(() => this.#value.get());
  }

  /** The groups, depth-first, as menus and commands name them. */
  groups(): ReadSignal<readonly DocumentLayoutGroup[]> {
    return this.#groupList;
  }

  /** The live pane for a tab id, once built. */
  paneFor(id: string): Widget | null {
    return this.#panes.get(id)?.content ?? null;
  }

  splitTab(id: string, side: DocSide): this {
    return this.#applyUser(id, (value) => splitTab(value, id, side));
  }

  moveTabToGroup(id: string, group: string): this {
    return this.#applyUser(id, (value) => moveTab(value, id, { kind: "join", group }));
  }

  /** Move a tab into the group beside its own (a new one when there is none). */
  moveTabToNeighbour(id: string, direction: DocDirection): this {
    const value = this.value();
    const group = groupsIn(value.root).find((candidate) => candidate.tabs.includes(id));
    if (!group) return this;
    const near = neighbourGroup(value, group.id, direction);
    if (near) return this.moveTabToGroup(id, near.id);
    const side: DocSide =
      direction === "left"
        ? "left"
        : direction === "right"
          ? "right"
          : direction === "up"
            ? "top"
            : "bottom";
    return this.splitTab(id, side);
  }

  /** Give the focus to the group beside the focused one. */
  focusGroup(direction: DocDirection): this {
    const value = this.value();
    const near = neighbourGroup(value, value.focusedGroup, direction);
    if (!near) return this;
    this.#apply((current) => focusGroup(current, near.id));
    if (near.active) this.#fireActivate(near.active);
    return this;
  }

  // ── Value plumbing ────────────────────────────────────────────────────────

  #apply(change: (value: DocumentLayoutValue) => DocumentLayoutValue): this {
    const before = this.value();
    const next = change(before);
    if (next === before) return this;
    this.#value.set(next);
    this.#render();
    this.#writeActive();
    return this;
  }

  /** A user operation that leaves `tab` active: apply, then tell the app. */
  #applyUser(tab: string, change: (value: DocumentLayoutValue) => DocumentLayoutValue): this {
    const before = this.value();
    this.#apply(change);
    if (this.value() !== before) this.#fireActivate(tab);
    return this;
  }

  #fireActivate(id: string): void {
    for (const handler of this.#onActivate) handler(id);
  }

  #syncTabs(tabs: readonly T[]): void {
    const ids = new Set(tabs.map((tab) => tab.id));
    if (this.#drag && !ids.has(this.#drag.tab)) {
      dbg("cancel", "tab left");
      this.#endDrag();
    }
    for (const [id, entry] of this.#panes) {
      if (ids.has(id)) continue;
      this.#panes.delete(id);
      this.#disposePane(entry);
    }
    const before = this.value();
    const next = reconcile(
      before,
      tabs.map((tab) => tab.id),
    );
    if (next !== before) this.#value.set(next);
    // Records may change while ids do not (a rename): frames re-read them.
    this.#render();
    this.#writeActive();
    const has = tabs.length > 0;
    if (this.#hadTabs && !has) this.#onEmpty?.();
    this.#hadTabs = has;
  }

  #fromApp(id: string | null): void {
    const value = this.value();
    if (id !== null && tabsIn(value).includes(id))
      this.#apply((current) => activateTab(current, id));
    else this.#writeActive();
  }

  /** Make the app's active signal name the focused group's active tab. */
  #writeActive(): void {
    const active = this.#active;
    if (!active) return;
    const want = focusedGroup(this.value()).active;
    if (untrack(() => active.get()) !== want) active.set(want);
  }

  #disposePane(entry: PaneEntry): void {
    if (entry.content && entry.content.lifecycle !== "disposed") entry.content.dispose();
    entry.dispose?.();
    if (entry.host.lifecycle !== "disposed") entry.host.dispose();
  }

  // ── Rendering ─────────────────────────────────────────────────────────────

  #render(): void {
    const value = this.value();
    const groups = groupsIn(value.root);
    const records = new Map(untrack(() => this.#tabs.get()).map((tab) => [tab.id, tab]));
    const single = groups.length === 1;
    // Two phases, as DockLayout renders: the DOM renderer only moves a widget
    // with its state intact (scroll, caret, a canvas) when both ends are
    // already live, so new shells attach empty and retained widgets move in
    // after a flush.
    const moves: (() => void)[] = [];
    const fresh = new Set<Widget>();

    for (const [index, group] of groups.entries()) {
      let entry = this.#groups.get(group.id);
      if (!entry) {
        entry = this.#buildGroup(group.id);
        this.#groups.set(group.id, entry);
        fresh.add(entry.frame);
      }
      entry.tabs.set(group.tabs.flatMap((id) => (records.has(id) ? [records.get(id)!] : [])));
      entry.active.set(group.active);
      entry.strong.set(single || group.id === value.focusedGroup);
      entry.label.set(`Group ${index + 1}`);
    }

    const previous = this.#splitShells;
    const next = new Map<DocTree, SplitShell<DocGroup>>();
    const claimed = new Set<SplitShell<DocGroup>>();
    const rootWidget = this.#build(value.root, previous, next, claimed, moves, fresh);
    if (rootWidget.parent !== this.#shellHost) {
      if (fresh.has(rootWidget)) this.#shellHost.child(rootWidget);
      else moves.push(() => this.#shellHost.child(rootWidget));
    }

    // Each tab's host goes to its group's body. A host never parented yet has
    // no state to lose and attaches now; a retained one moves after the flush.
    for (const group of groups) {
      const body = this.#groups.get(group.id)!.frame.body;
      for (const id of group.tabs) {
        const entry = this.#paneEntry(id);
        if (entry.host.parent === body) continue;
        if (!entry.host.parent) body.child(entry.host);
        else moves.push(() => body.child(entry.host));
      }
    }
    if (moves.length && this.lifecycle === "mounted") this.flush();
    for (const move of moves) move();

    for (const group of groups) {
      for (const id of group.tabs) {
        const entry = this.#panes.get(id)!;
        const showing = id === group.active;
        if (showing) this.#ensureContent(entry, records.get(id));
        entry.host.hidden(!showing);
      }
    }

    // The trailing widget and the empty state live in the focused group's
    // frame. Re-home them BEFORE disposing frames the arrangement dropped: the
    // group being collapsed is usually the one that had them.
    const focused = this.#groups.get(value.focusedGroup)?.frame;
    if (this.#trailing && focused && !focused.contains(this.#trailing)) {
      for (const entry of this.#groups.values()) entry.frame.trailing(null);
      focused.trailing(this.#trailing);
    }
    if (this.#empty) {
      const empty = !tabsIn(value).length;
      const home = focused?.body;
      if (home && this.#empty.parent !== home) home.child(this.#empty);
      this.#empty.hidden(!empty);
    }

    // Shells and frames the new arrangement no longer uses.
    for (const shell of previous.values()) if (!claimed.has(shell)) shell.widget.dispose();
    this.#splitShells = next;
    const live = new Set(groups.map((group) => group.id));
    for (const [id, entry] of this.#groups) {
      if (live.has(id)) continue;
      this.#groups.delete(id);
      entry.frame.trailing(null);
      entry.frame.dispose();
    }
  }

  #build(
    node: DocTree,
    previous: Map<DocTree, SplitShell<DocGroup>>,
    next: Map<DocTree, SplitShell<DocGroup>>,
    claimed: Set<SplitShell<DocGroup>>,
    moves: (() => void)[],
    fresh: Set<Widget>,
  ): Widget {
    if (!isSplit(node)) return this.#groups.get((node as DocGroup).id)!.frame;
    const children = node.children.map((child) =>
      this.#build(child, previous, next, claimed, moves, fresh),
    );
    let shell: SplitShell<DocGroup> | undefined;
    const cached = previous.get(node);
    if (cached && !claimed.has(cached) && adoptSplitShell(cached, node, children, DOC_SIZE_POLICY))
      shell = cached;
    if (!shell) {
      for (const candidate of previous.values()) {
        if (claimed.has(candidate)) continue;
        if (!adoptSplitShell(candidate, node, children, DOC_SIZE_POLICY)) continue;
        shell = candidate;
        break;
      }
    }
    if (!shell) {
      shell = createSplitShell(node, this.#splitShell, (slot, index) => {
        const child = children[index]!;
        if (fresh.has(child)) slot.child(child);
        else moves.push(() => slot.child(child));
      });
      fresh.add(shell.widget);
    }
    claimed.add(shell);
    next.set(node, shell);
    return shell.widget;
  }

  #buildGroup(id: string): GroupEntry<T> {
    const tabs = signal<readonly T[]>([]);
    const active = signal<string | null>(null);
    const strong = signal(true);
    const label = signal("Group 1");
    const frame = new DocumentGroupFrame<T>(id)
      .bindTabs(tabs)
      .bindActive(active)
      .bindStrong(strong)
      .bindLabel(label)
      .onActivate((tab) => this.#applyUser(tab, (value) => activateTab(value, tab)))
      .onClose((tab) => this.#onClose?.(tab))
      .onGrip((sample) => this.#onGrip(sample))
      .onTabMenu((tab, x, y) => this.#openTabMenu(tab, x, y))
      .onFocusRequest(() => this.#apply((value) => focusGroup(value, id)));
    return { frame, tabs, active, strong, label };
  }

  #paneEntry(id: string): PaneEntry {
    let entry = this.#panes.get(id);
    if (!entry) {
      entry = {
        host: new Box().absolute().inset(0).semantics({ role: "tabpanel" }),
        content: null,
        dispose: null,
      };
      this.#panes.set(id, entry);
    }
    return entry;
  }

  #ensureContent(entry: PaneEntry, tab: T | undefined): void {
    const factory = this.#factory;
    if (entry.content || !factory || !tab) return;
    // Built once and kept for the tab's life, so it gets its own reactive
    // scope: built under the render, its effects would die with it.
    untrack(() =>
      root((dispose) => {
        entry.dispose = dispose;
        entry.content = factory(tab).absolute().inset(0);
        entry.host.child(entry.content);
      }),
    );
  }

  #minExtent(node: DocTree, axis: "x" | "y"): number {
    if (!isSplit(node)) return DOC_SIZE_POLICY.minPx;
    const parts = node.children.map((child) => this.#minExtent(child, axis));
    return node.axis === axis ? parts.reduce((sum, part) => sum + part, 0) : Math.max(...parts);
  }

  #pathOf(target: DocTree): SplitPath | null {
    return findPath<DocGroup>(this.value().root, (node) => node === target);
  }

  // ── Tab menu ──────────────────────────────────────────────────────────────

  #openTabMenu(tab: string, x: number, y: number): void {
    if (!this.environment) return;
    openContextMenu(x, y, this.tabMenu(tab), this.environment);
  }

  /** The rows a tab's right-click menu shows. */
  tabMenu(tab: string): MenuItem[] {
    const value = this.value();
    const own = groupsIn(value.root).find((group) => group.tabs.includes(tab));
    if (!own) return [];
    const record = untrack(() => this.#tabs.get()).find((candidate) => candidate.id === tab);
    const others = own.tabs.filter((id) => id !== tab);
    const groups = untrack(() => this.groups().get());
    const items: MenuItem[] = [
      ...(record?.closable === false
        ? []
        : [{ label: "Close", iconName: "close", action: () => this.#onClose?.(tab) }]),
      {
        label: "Close Others",
        disabled: !others.length,
        action: () => {
          for (const id of others) this.#onClose?.(id);
        },
      },
      { separator: true },
      {
        label: "Split Right",
        disabled: own.tabs.length < 2,
        action: () => this.splitTab(tab, "right"),
      },
      {
        label: "Split Down",
        disabled: own.tabs.length < 2,
        action: () => this.splitTab(tab, "bottom"),
      },
      {
        label: "Move to Group",
        disabled: groups.length < 2,
        items: groups
          .filter((group) => group.id !== own.id)
          .map((group) => ({
            label: group.label,
            action: () => this.moveTabToGroup(tab, group.id),
          })),
      },
    ];
    const extra = this.#tabMenuItems?.(tab) ?? [];
    return extra.length ? [...items, { separator: true }, ...extra] : items;
  }

  // ── Drag ──────────────────────────────────────────────────────────────────

  #onGrip(sample: DocumentGroupGrip): void {
    if (sample.phase === "down") {
      this.#endDrag();
      this.#drag = {
        tab: sample.tab,
        pointerId: sample.pointerId,
        startX: sample.x,
        startY: sample.y,
        phase: "armed",
        rects: [],
        target: null,
        releaseEscape: null,
      };
      dbg("arm", sample.tab);
      return;
    }
    const drag = this.#drag;
    if (!drag || drag.pointerId !== sample.pointerId) return;
    if (sample.phase === "cancel") {
      dbg("cancel", "pointer");
      return this.#endDrag();
    }
    if (drag.phase === "armed" && sample.phase === "move") {
      if (Math.hypot(sample.x - drag.startX, sample.y - drag.startY) >= DRAG_THRESHOLD)
        this.#lift(drag);
    }
    if (drag.phase === "dragging") this.#track(drag, sample.x, sample.y);
    if (sample.phase === "up") {
      const target = drag.phase === "dragging" ? drag.target : null;
      const tab = drag.tab;
      this.#endDrag();
      if (target) {
        dbg("drop", JSON.stringify(target));
        this.#applyUser(tab, (value) => moveTab(value, tab, target));
      }
    }
  }

  #measure(): DocGroupRects[] {
    return groupsIn(this.value().root).flatMap((group) => {
      const frame = this.#groups.get(group.id)?.frame;
      if (!frame) return [];
      return [
        {
          group: group.id,
          strip: frame.stripRect(),
          pane: frame.paneRect(),
          tabs: frame.tabRects(),
        },
      ];
    });
  }

  #lift(drag: DragState): void {
    drag.phase = "dragging";
    drag.rects = this.#measure();
    dbg("lift", drag.tab, drag.rects.length, "groups");
    this.#openOverlay(drag.tab);
    if (this.environment) {
      drag.releaseEscape = this.environment.services.keyboard.push(
        "doc-layout-drag",
        (event) => {
          if (event.kind !== "down" || event.key !== "Escape") return;
          if (this.#drag === drag) {
            dbg("cancel", "escape");
            drag.phase = "cancelled";
            drag.target = null;
            this.#closeOverlay();
          }
          return true;
        },
        { tier: "transient" },
      );
    }
  }

  #track(drag: DragState, x: number, y: number): void {
    const region = regionAt(drag.rects, x, y);
    const target = region ? effectiveTarget(this.value(), drag.tab, region) : null;
    if (JSON.stringify(target) !== JSON.stringify(drag.target))
      dbg("target", JSON.stringify(target));
    drag.target = target;
    const overlay = this.#overlay;
    if (!overlay) return;
    const area = target ? previewRect(drag.rects, target) : null;
    if (area) overlay.tint.left(area.left).top(area.top).w(area.width).h(area.height).hidden(false);
    else overlay.tint.hidden();
    overlay.ghost
      .left(x + 12)
      .top(y + 12)
      .hidden(false);
  }

  #endDrag(): void {
    const drag = this.#drag;
    if (!drag) return;
    this.#drag = null;
    drag.releaseEscape?.();
    this.#closeOverlay();
  }

  #openOverlay(tab: string): void {
    if (this.#overlay || !this.environment) return;
    const record = untrack(() => this.#tabs.get()).find((candidate) => candidate.id === tab);
    const tint = new Box().absolute().bg(accentColor(0.22)).border(accentColor(0.7)).hidden();
    const ghost = new Box()
      .absolute()
      .padX(10)
      .padY(4)
      .bg(buttonColor())
      .border(accentColor(0.7))
      .color(foregroundColor())
      .opacity(0.9)
      .hidden()
      .child(new Label().bindText(record ? readTabTitle(record) : { get: () => tab }).size(15));
    const surface = new Surface()
      .fixed()
      .inset(0)
      .noPointer()
      .z(Z_BANDS.dockGuide)
      .ariaHidden()
      .children([tint, ghost]);
    surface.open(this.environment);
    this.#overlay = { surface, tint, ghost };
  }

  #closeOverlay(): void {
    const overlay = this.#overlay;
    if (!overlay) return;
    this.#overlay = null;
    overlay.surface.close();
  }
}
