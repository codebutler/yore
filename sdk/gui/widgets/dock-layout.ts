// Retained DockLayout widget (Wrench roadmap I6; auto-hide and named modes,
// I11 D1).

import {
  readPersistentValue,
  writePersistentValue,
} from "../../platform/renderer/persistent-storage.ts";
import type { Rect } from "../../platform/renderer/types.ts";
import {
  DOCK_GUIDE_SIZE,
  DOCK_MIN_PX,
  DOCK_SIDES,
  activatePanel,
  autoHideExtent,
  autoHideSideOf,
  closePanel,
  dockPanel,
  dropRect,
  groupsIn,
  guidesAt,
  hasCenter,
  hitTest,
  isPanelOpen,
  isPanelVisible,
  nodeAt,
  parse,
  pathOfPanel,
  pinPanel,
  reconcile,
  reorderTab,
  resizeAutoHide,
  resizeSplit,
  serialize,
  showPanel,
  unpinPanel,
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
import type { Dispose } from "../widget-kernel.ts";
import type { MenuItem } from "../menu.ts";
import { computed, effect, signal, untrack, type ReadSignal, type Signal } from "../reactive.ts";
import { createSplitDivider, type SplitDivider } from "../split-divider.ts";
import { Box } from "./box.ts";
import { DockPanelFrame, type DockPanelGrip } from "./dock-panel-frame.ts";
import { Icon } from "./icon.ts";
import { Span } from "./span.ts";
import {
  type Widget,
  accentColor,
  buttonColor,
  foregroundColor,
  px,
  windowColor,
} from "./widget.ts";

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
  /** Persist the arrangement under `yore-dock.<persistKey>` (the default
   *  mode) and `yore-dock.<persistKey>#<mode>` (each named mode). */
  readonly persistKey?: string;
  readonly defaultLayout: DockLayoutValue;
  /** Named modes beyond the default one ("run" beside an IDE's design
   *  layout), each with its own default arrangement. A mode keeps its own
   *  arrangement, visibility, and slide-out sizes; `setMode` swaps between
   *  them, moving the live panel content rather than rebuilding it. */
  readonly modes?: Readonly<Record<string, DockLayoutValue>>;
}

/** The mode a DockLayout starts in; `defaultLayout` is its default. */
export const DOCK_DEFAULT_MODE = "default";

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

/** An auto-hidden panel whose content exists: a slide-out, laid out even while
 *  closed (hidden, never display-less) so a scroll offset or a half-typed
 *  field survives the panel's time in the strip. */
interface PinnedShell {
  readonly panel: string;
  side: DockSide;
  readonly container: Box;
  readonly frame: DockPanelFrame;
  /** Rebuilt when the panel moves between a vertical and a horizontal edge. */
  divider: (SplitDivider & { readonly axis: "x" | "y" }) | null;
  /** The live extent, ahead of the model during a resize drag. */
  extent: number;
}

interface ModeState {
  readonly name: string;
  readonly defaultLayout: DockLayoutValue;
  readonly storageKey: string | null;
  readonly loaded: DockLayoutValue;
  pristine: boolean;
  readonly value: Signal<DockLayoutValue>;
}

interface FlyoutState {
  readonly panel: string;
  /** False while shown by hover alone: leaving it closes it. */
  sticky: boolean;
  releaseEscape: (() => void) | null;
}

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
const HOVER_OPEN_MS = 300;
const HOVER_CLOSE_MS = 400;
const SLIDE_MS = 150;
const STRIP_PX = 22;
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
 *  sidebar or master/detail pair is a `SplitView`.
 *
 *  Auto-hide: a header's pushpin sends its panel to the strip on the nearest
 *  edge. Hovering or pressing the strip tab slides the panel out over the
 *  layout; an outside press or Escape slides it back; its pushpin docks it
 *  where it was. Named modes (`options.modes` + `setMode`) keep one
 *  arrangement each. */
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
  readonly #stage: Box;
  readonly #strips: Record<DockSide, Box>;
  readonly #stripTabs = new Map<string, Box>();
  #stripKeys: Record<DockSide, string> = { left: "", right: "", top: "", bottom: "" };
  readonly #pinned = new Map<string, PinnedShell>();
  readonly #modes = new Map<string, ModeState>();
  readonly #mode = signal(DOCK_DEFAULT_MODE);
  readonly #openPanel = signal<string | null>(null);
  #flyout: FlyoutState | null = null;
  /** Close animation still running after `#flyout` is cleared. An immediate
   *  close settles it, so a reopen does not adopt the offstage transform. */
  #flyoutExit: { readonly panel: string; readonly finish: () => void } | null = null;
  #hoverTimer: Dispose | null = null;
  #shells = new Map<DockTree, Shell>();
  #onLayoutChange: ((value: DockLayoutValue) => void) | null = null;
  #drag: DragState | null = null;
  #rendered: DockLayoutValue | null = null;

  constructor(options: DockLayoutOptions) {
    super();
    this.#options = options;
    this.#addMode(DOCK_DEFAULT_MODE, options.defaultLayout, "");
    for (const [name, layout] of Object.entries(options.modes ?? {})) {
      if (name === DOCK_DEFAULT_MODE) throw new Error(`dock mode "${name}" is reserved`);
      this.#addMode(name, layout, `#${name}`);
    }

    this.relative().flexCol().items("stretch").minW(0).minH(0);
    this.#shellHost = new Box().flexCol().items("stretch").grow().minW(0).minH(0);
    // Slide-outs overlay the stage, so the stage is their positioning box.
    this.#stage = new Box()
      .relative()
      .flexCol()
      .items("stretch")
      .grow()
      .minW(0)
      .minH(0)
      .child(this.#shellHost);
    this.#strips = {
      left: this.#buildStrip("left"),
      right: this.#buildStrip("right"),
      top: this.#buildStrip("top"),
      bottom: this.#buildStrip("bottom"),
    };
    const middle = new Box()
      .flexRow()
      .items("stretch")
      .grow()
      .minW(0)
      .minH(0)
      .children([this.#strips.left, this.#stage, this.#strips.right]);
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
    this.children([this.#strips.top, middle, this.#strips.bottom, this.#park, this.#guideLayer]);

    // Only the current mode's value is a dependency: building a panel's
    // content must not subscribe the render to whatever signals it reads.
    this.own(
      effect(() => {
        const value = this.#signal().get();
        untrack(() => this.#render(value));
      }),
    );
    this.own(() => this.#endDrag());
    this.own(() => this.#closeFlyout({ animate: false }));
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

  onLayoutChange(handler: (value: DockLayoutValue) => void): this {
    this.#onLayoutChange = handler;
    return this;
  }

  // ── Commands ──────────────────────────────────────────────────────────────

  /** Open a panel: reopen a closed one where it last sat, activate a docked
   *  one, slide an auto-hidden one out. */
  show(id: string): this {
    if (autoHideSideOf(this.value(), id)) {
      this.#openFlyout(id, "command");
      return this;
    }
    return this.#apply((value) => showPanel(value, id, this.#mode_().defaultLayout));
  }

  close(id: string): this {
    return this.#apply((value) => closePanel(value, id));
  }

  toggle(id: string): this {
    return isPanelOpen(this.value(), id) ? this.close(id) : this.show(id);
  }

  activatePanel(id: string): this {
    return this.#apply((value) => activatePanel(value, id));
  }

  /** Auto-hide a docked panel into an edge strip — by default the edge it sits
   *  nearest. */
  pin(id: string, side?: DockSide): this {
    return this.#apply((value) => pinPanel(value, id, side));
  }

  /** Dock an auto-hidden panel back where it was pinned from. */
  unpin(id: string): this {
    return this.#apply((value) => unpinPanel(value, id, this.#mode_().defaultLayout));
  }

  /** Restore the current mode's default arrangement. */
  reset(): this {
    const { defaultLayout } = this.#mode_();
    return this.#apply(() => reconcile(defaultLayout, [...this.#panels.keys()], defaultLayout));
  }

  /** The current mode's arrangement. */
  value(): DockLayoutValue {
    return untrack(() => this.#signal().get());
  }

  /** Switch to a named mode (or back to `DOCK_DEFAULT_MODE`). Each mode keeps
   *  its own arrangement; switching moves the live panel content into the
   *  other arrangement — content is never rebuilt. */
  setMode(name: string): this {
    if (!this.#modes.has(name)) throw new Error(`unknown dock mode "${name}"`);
    if (name === untrack(() => this.#mode.get())) return this;
    this.#closeFlyout({ animate: false });
    this.#mode.set(name);
    return this;
  }

  mode(): ReadSignal<string> {
    return this.#mode;
  }

  /** Docked or auto-hidden — true until the panel is closed. */
  isVisible(id: string): ReadSignal<boolean> {
    return computed(() => isPanelOpen(this.#signal().get(), id));
  }

  /** The auto-hidden panel currently slid out, or null. */
  slidOut(): ReadSignal<string | null> {
    return this.#openPanel;
  }

  /** Ready-made "View" entries: one checkable row per panel, then Reset. */
  viewMenuItems(): MenuItem[] {
    const value = this.value();
    const rows: MenuItem[] = [...this.#panels.values()].map(({ spec }) => ({
      label: spec.title,
      indicator: "check",
      current: isPanelOpen(value, spec.id),
      action: () => this.toggle(spec.id),
    }));
    return [...rows, { separator: true }, { label: "Reset Layout", action: () => this.reset() }];
  }

  // ── Value plumbing ────────────────────────────────────────────────────────

  #addMode(name: string, defaultLayout: DockLayoutValue, suffix: string): void {
    const key = this.#options.persistKey;
    const storageKey = key ? `yore-dock.${key}${suffix}` : null;
    const loaded = storageKey
      ? parse(readPersistentValue(storageKey), defaultLayout)
      : defaultLayout;
    this.#modes.set(name, {
      name,
      defaultLayout,
      storageKey,
      loaded,
      pristine: true,
      // Nothing is registered yet, so nothing renders yet: each `.panel()`
      // call re-derives the arrangement from the persisted blob.
      value: signal(reconcile(loaded, [], defaultLayout)),
    });
  }

  #mode_(): ModeState {
    return this.#modes.get(this.#mode.get())!;
  }

  #signal(): Signal<DockLayoutValue> {
    return this.#mode_().value;
  }

  /** Until the user changes something, a mode's arrangement is re-derived from
   *  its persisted blob each time a panel registers — reconciling against a
   *  half-registered set would drop the positions of panels not declared yet.
   *  Every mode is reconciled, not just the showing one. */
  #reconcile(): void {
    const ids = [...this.#panels.keys()];
    for (const mode of this.#modes.values()) {
      const current = untrack(() => mode.value.get());
      const next = reconcile(mode.pristine ? mode.loaded : current, ids, mode.defaultLayout);
      if (next !== current) mode.value.set(next);
    }
  }

  #apply(change: (value: DockLayoutValue) => DockLayoutValue): this {
    const before = this.value();
    const next = change(before);
    if (next === before) return this;
    this.#commit(next);
    return this;
  }

  #commit(next: DockLayoutValue): void {
    const mode = untrack(() => this.#mode_());
    mode.pristine = false;
    mode.value.set(next);
    if (mode.storageKey) writePersistentValue(mode.storageKey, serialize(next));
    this.#onLayoutChange?.(next);
  }

  // ── Rendering ─────────────────────────────────────────────────────────────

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
    // Auto-hidden panels whose content exists get (or keep) a slide-out; one
    // built this render is attached empty now and filled in phase 2.
    for (const side of DOCK_SIDES) {
      for (const panel of value.autoHide[side]) {
        const entry = this.#panels.get(panel);
        if (!entry?.built) continue;
        const shell = this.#pinned.get(panel);
        if (shell) this.#placePinned(shell, side, autoHideExtent(value, panel));
        else moves.push(this.#buildPinned(panel, side, autoHideExtent(value, panel)));
      }
    }
    if (moves.length) {
      this.flush();
      for (const move of moves) move();
    }

    // A closed panel's content is parked (hidden, alive) before the frame
    // that held it is disposed.
    for (const entry of this.#panels.values()) {
      const id = entry.spec.id;
      const held = isPanelVisible(value, id) || (autoHideSideOf(value, id) && this.#pinned.has(id));
      if (entry.built && !held && entry.host.parent !== this.#park) this.#park.child(entry.host);
    }
    const kept = new Set(next.values());
    for (const shell of previous.values()) {
      if (kept.has(shell)) continue;
      if (shell.kind === "tabs") shell.widget.releaseTools();
      if (shell.kind !== "center") shell.widget.dispose();
    }
    this.#shells = next;
    for (const shell of this.#pinned.values()) {
      if (autoHideSideOf(value, shell.panel)) continue;
      if (this.#flyout?.panel === shell.panel) this.#closeFlyout({ animate: false });
      this.#pinned.delete(shell.panel);
      shell.frame.releaseTools();
      shell.container.dispose();
    }
    this.#syncStrips(value);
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
      .onPin((panel) => this.pin(panel))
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

  /** Slide-out floor for `side`: the panel's declared minimum on that axis,
   *  and never below the global dock floor. */
  #autoHideMin(panel: string, side: DockSide): number {
    const spec = this.#panels.get(panel)?.spec;
    const declared = (side === "left" || side === "right" ? spec?.minWidth : spec?.minHeight) ?? 0;
    return Math.max(DOCK_MIN_PX, declared);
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

  // ── Auto-hide ─────────────────────────────────────────────────────────────

  #buildStrip(side: DockSide): Box {
    const vertical = side === "left" || side === "right";
    const strip = new Box()
      .flexNone()
      .gap(2)
      .bg(buttonColor())
      .semantics({ role: "toolbar", label: `Auto-hidden panels, ${side} edge` })
      .hidden();
    if (vertical) strip.flexCol().items("stretch").w(STRIP_PX).padY(4);
    else strip.flexRow().items("stretch").h(STRIP_PX).padX(4);
    const edge = foregroundColor(0.15);
    if (side === "left") strip.borderRight(edge);
    else if (side === "right") strip.borderLeft(edge);
    else if (side === "top") strip.borderBottom(edge);
    else strip.borderTop(edge);
    return strip;
  }

  /** Rebuild a strip's tabs when its panel list changes; hide it when empty. */
  #syncStrips(value: DockLayoutValue): void {
    for (const side of DOCK_SIDES) {
      const panels = value.autoHide[side];
      const key = panels.join("\u0000");
      if (key === this.#stripKeys[side]) continue;
      this.#stripKeys[side] = key;
      const strip = this.#strips[side];
      for (const child of strip.childNodes.slice()) child.dispose();
      for (const panel of panels) {
        const tab = this.#buildStripTab(panel, side);
        this.#stripTabs.set(panel, tab);
        strip.child(tab);
      }
      strip.hidden(!panels.length);
    }
    for (const [panel, tab] of this.#stripTabs) {
      if (tab.lifecycle === "disposed" || !autoHideSideOf(value, panel)) {
        if (this.#stripTabs.get(panel) === tab) this.#stripTabs.delete(panel);
      }
    }
  }

  #buildStripTab(panel: string, side: DockSide): Box {
    const spec = this.#panels.get(panel)?.spec;
    const title = spec?.title ?? panel;
    const vertical = side === "left" || side === "right";
    const label = new Span(title).size(12).nowrap();
    if (vertical) label.verticalText();
    const tab = new Box()
      .inlineFlex()
      .items("center")
      .gap(4)
      .flexNone()
      .cursor("pointer")
      .noSelect()
      .color(foregroundColor(0.75))
      .semantics({ role: "button", label: title, focusable: true, tabIndex: 0 })
      .hover((style) => style.bg(foregroundColor(0.08)).color(foregroundColor()))
      .selected(
        computed(() => this.#openPanel.get() === panel),
        (style) => style.bg(accentColor(0.15)).color(foregroundColor()),
      )
      .onClick(() => {
        const open = this.#flyout;
        if (open?.panel === panel && open.sticky) this.#closeFlyout({ restoreFocus: false });
        else this.#openFlyout(panel, "click");
      })
      .onKeyEvent((event) => {
        if (event.kind !== "down" || (event.key !== "Enter" && event.key !== " ")) return;
        // A hover-shown slide-out is not sticky. Enter pins it open (and
        // focuses it), matching a click; only a second press toggles it shut.
        const open = this.#flyout;
        if (open?.panel === panel && open.sticky) this.#closeFlyout({ restoreFocus: true });
        else this.#openFlyout(panel, "key");
        return { type: "consume" };
      })
      .onHoverChange((hovered) => {
        this.#cancelHover();
        if (hovered) {
          if (this.#flyout?.panel !== panel) {
            this.#later(HOVER_OPEN_MS, () => this.#openFlyout(panel, "hover"));
          }
        } else this.#closeUnlessSticky();
      });
    if (vertical) tab.flexCol().padY(6).padX(2);
    else tab.padX(6).padY(2);
    if (spec?.icon) tab.child(new Icon(spec.icon).w(12).h(12));
    tab.child(label);
    return tab;
  }

  /** Build an auto-hidden panel's slide-out, attached (closed) to the stage.
   *  Returns the phase-2 move that brings the retained content in. */
  #buildPinned(panel: string, side: DockSide, extent: number): () => void {
    const entry = this.#panels.get(panel)!;
    const spec = entry.spec;
    const frame = new DockPanelFrame(
      [
        {
          id: panel,
          title: spec.title,
          icon: spec.icon,
          closable: spec.closable,
          tools: entry.tools ?? [],
        },
      ],
      panel,
    )
      .autoHidden()
      .onPin((id) => this.unpin(id))
      .onClose((id) => this.close(id))
      .onGrip((sample) => this.#onGrip(sample));
    const container = new Box()
      .absolute()
      .z(10)
      .items("stretch")
      .bg(buttonColor())
      .shadow(foregroundColor(0.3), 0, 0, 10)
      .semantics({ role: "group", label: spec.title, focusable: true, tabIndex: -1 })
      .visibility("hidden")
      .pointerEvents("none")
      .onPointer((event) => {
        // A press inside a hover-shown slide-out keeps it open.
        if (event.phase === "down" && this.#flyout?.panel === panel) this.#flyout.sticky = true;
      })
      .onHoverChange((hovered) => {
        this.#cancelHover();
        if (!hovered) this.#closeUnlessSticky();
      })
      .onOutsidePress((event) => {
        if (this.#flyout?.panel !== panel) return;
        const tab = this.#stripTabs.get(panel);
        if (tab && event.targetWidgets.includes(tab.id)) return;
        this.#closeFlyout({ restoreFocus: false });
      });
    const shell: PinnedShell = {
      panel,
      side,
      container,
      frame,
      divider: null,
      extent,
    };
    this.#pinned.set(panel, shell);
    this.#placePinned(shell, side, extent);
    this.#stage.child(container);
    return () => {
      frame.body.child(entry.host);
      const open = this.#flyout?.panel === panel;
      entry.host.visibility(open ? "visible" : "hidden").pointerEvents(open ? "auto" : "none");
    };
  }

  /** Anchor a slide-out to its edge of the stage, divider on the inner side.
   *  The extent is at least the panel's declared minimum, so a default or a
   *  saved size from before that floor cannot open the flyout smaller. */
  #placePinned(shell: PinnedShell, side: DockSide, extent: number): void {
    const { container, frame } = shell;
    const vertical = side === "left" || side === "right";
    const axis = vertical ? "x" : "y";
    const moved = shell.side !== side || !shell.divider;
    const size = Math.max(extent, this.#autoHideMin(shell.panel, side));
    shell.side = side;
    shell.extent = size;
    container.layout({
      left: side === "right" ? undefined : px(0),
      right: side === "left" ? undefined : px(0),
      top: side === "bottom" ? undefined : px(0),
      bottom: side === "top" ? undefined : px(0),
      width: vertical ? px(size) : undefined,
      height: vertical ? undefined : px(size),
    });
    if (moved) {
      if (vertical) container.flexRow();
      else container.flexCol();
      container.items("stretch");
      if (shell.divider?.axis !== axis) {
        shell.divider?.handle.dispose();
        shell.divider = this.#buildFlyoutDivider(shell.panel, axis);
      }
      const handle = shell.divider!.handle;
      const before = side === "right" || side === "bottom";
      container.children(before ? [handle, frame] : [frame, handle]);
    }
    shell.divider!.value(size, this.#autoHideMin(shell.panel, side), undefined);
    if (size !== extent) this.#apply((value) => resizeAutoHide(value, shell.panel, size));
  }

  #buildFlyoutDivider(panel: string, axis: "x" | "y"): SplitDivider & { axis: "x" | "y" } {
    let start = 0;
    const shell = () => this.#pinned.get(panel);
    const resize = (delta: number) => {
      const pinned = shell();
      if (!pinned) return;
      const stage = this.#stage.measure();
      const room = pinned.side === "left" || pinned.side === "right" ? stage.width : stage.height;
      const sign = pinned.side === "right" || pinned.side === "bottom" ? -1 : 1;
      const extent = Math.round(
        Math.max(
          this.#autoHideMin(panel, pinned.side),
          Math.min(room - STRIP_PX * 2, start + sign * delta),
        ),
      );
      this.#placePinned(pinned, pinned.side, extent);
    };
    const divider = createSplitDivider({
      axis,
      color: accentColor(0.3),
      hoverColor: accentColor(0.6),
      label: "Resize panel",
      onDragStart: () => {
        start = shell()?.extent ?? 0;
      },
      onDragMove: (delta) => resize(delta),
      onKey: (key, big) => {
        // A key step is pointer travel: "lower" moves the divider left/up.
        start = shell()?.extent ?? 0;
        const stride = big ? 80 : 8;
        resize(key === "lower" ? -stride : key === "upper" ? stride : key === "home" ? -1e6 : 1e6);
      },
      onCommit: () => {
        const pinned = shell();
        if (pinned) this.#apply((value) => resizeAutoHide(value, panel, pinned.extent));
      },
    });
    return { ...divider, axis };
  }

  #later(ms: number, run: () => void): void {
    this.#cancelHover();
    const scheduler = this.environment?.services.scheduler;
    if (!scheduler) return;
    this.#hoverTimer = scheduler.delay(ms, () => {
      this.#hoverTimer = null;
      run();
    });
  }

  #cancelHover(): void {
    this.#hoverTimer?.();
    this.#hoverTimer = null;
  }

  #closeUnlessSticky(): void {
    if (this.#flyout && !this.#flyout.sticky) {
      this.#later(HOVER_CLOSE_MS, () => {
        if (this.#flyout && !this.#flyout.sticky) this.#closeFlyout({ restoreFocus: false });
      });
    }
  }

  /** Slide an auto-hidden panel out. `hover` shows it until the pointer
   *  leaves; anything else keeps it until an outside press, Escape, or its
   *  tab. `key` also moves focus into it. */
  #openFlyout(panel: string, how: "hover" | "click" | "key" | "command"): void {
    this.#cancelHover();
    const value = this.value();
    if (!autoHideSideOf(value, panel)) return;
    if (this.#flyout?.panel === panel) {
      if (how !== "hover") this.#flyout.sticky = true;
      if (how === "key" || how === "command") this.#pinned.get(panel)?.container.focus();
      return;
    }
    this.#closeFlyout({ animate: false });
    const entry = this.#entry(panel);
    if (!entry) return;
    if (!this.#pinned.has(panel)) {
      const side = autoHideSideOf(value, panel)!;
      const move = this.#buildPinned(panel, side, autoHideExtent(value, panel));
      this.flush();
      move();
    }
    const shell = this.#pinned.get(panel)!;
    this.#flyout = { panel, sticky: how !== "hover", releaseEscape: null };
    this.#openPanel.set(panel);
    this.#stage.clip();
    // While open the slide-out is a tab stop, so Tab from it walks into its
    // content instead of restarting at the window's first stop.
    shell.container
      .visibility("visible")
      .pointerEvents("auto")
      .semantics({ tabIndex: 0 })
      .interactions({ outsidePress: true });
    entry.host.visibility("visible").pointerEvents("auto");
    if (this.environment) {
      const flyout = this.#flyout;
      flyout.releaseEscape = this.environment.services.keyboard.push(
        "dock-flyout",
        (event) => {
          if (event.kind !== "down" || event.key !== "Escape" || this.#flyout !== flyout) return;
          this.#closeFlyout({ restoreFocus: true });
          return true;
        },
        { tier: "transient" },
      );
      shell.container.enter(this.#offstage(shell), SLIDE_MS);
    }
    if (how === "key" || how === "command") shell.container.focus();
  }

  #offstage(shell: PinnedShell): { translateX?: number; translateY?: number } {
    const distance = shell.extent + 8;
    if (shell.side === "left") return { translateX: -distance };
    if (shell.side === "right") return { translateX: distance };
    if (shell.side === "top") return { translateY: -distance };
    return { translateY: distance };
  }

  #closeFlyout(options: { animate?: boolean; restoreFocus?: boolean } = {}): void {
    this.#cancelHover();
    if (!this.#flyout) {
      // The slide-out is already logically closed, but its exit may still be
      // translating it offstage. Snap that home before a reopen reads it.
      if (options.animate === false) this.#flyoutExit?.finish();
      return;
    }
    const flyout = this.#flyout;
    this.#flyout = null;
    this.#openPanel.set(null);
    flyout.releaseEscape?.();
    const shell = this.#pinned.get(flyout.panel);
    const host = this.#panels.get(flyout.panel)?.host;
    if (options.restoreFocus) {
      const tab = this.#stripTabs.get(flyout.panel);
      if (tab?.lifecycle === "mounted") tab.focus();
    }
    if (!shell || shell.container.lifecycle === "disposed") return;
    shell.container.interactions({ outsidePress: false });
    const settle = () => {
      if (this.#flyoutExit?.panel === flyout.panel) this.#flyoutExit = null;
      if (this.#flyout?.panel === flyout.panel || shell.container.lifecycle === "disposed") return;
      shell.container
        .paint({ motion: undefined })
        .visibility("hidden")
        .pointerEvents("none")
        .semantics({ tabIndex: -1 })
        .translate(0, 0);
      if (host && host.parent === shell.frame.body) host.visibility("hidden").pointerEvents("none");
      if (!this.#flyout) this.#stage.overflow("visible");
    };
    const reduced = this.environment?.services.preferences.read().reducedMotion ?? true;
    if (options.animate === false || reduced) {
      settle();
      return;
    }
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      settle();
    };
    this.#flyoutExit = { panel: flyout.panel, finish };
    void shell.container.exit(this.#offstage(shell), SLIDE_MS).then(finish);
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
