// Retained artboard policy. The renderer realizes widgets and pointer capture;
// document geometry belongs to the caller and changes only through proposals.
import { requiredValue } from "../invariant.ts";
import { requiredItem } from "../../../std/array.ts";
import { effect, signal, untrack, root, type ReadSignal } from "../../../std/signal.ts";
import {
  absoluteRect,
  applyResize,
  clampMove,
  clampSharedDelta,
  dropTarget,
  flowIndex,
  flowInsertion,
  hitHandle,
  hitItem,
  isWithin,
  marqueeHits,
  onSurface,
  parentsOf,
  snap,
  type DesignItem,
  type DesignSize,
  type DesignRect,
  type DesignTool,
  type DesignChange,
  type DesignHandle,
  type DesignFlow,
} from "../../design-surface-geom.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { perfPhase } from "../../../platform/perf-debug.ts";
import { Sizing, type AxisSizing, type SizingMode } from "../../sizing.ts";
import { applyFlowLayout } from "../flow-layout.ts";
import { Box } from "./box.ts";
import { EmptyNote } from "./empty-note.ts";
import { Text } from "./text.ts";
import { SelectionMarquee } from "./selection-marquee.ts";
import { VectorCanvas } from "./vector-canvas.ts";
import {
  Widget,
  accentColor,
  foregroundColor,
  windowColor,
  type PointerSample,
  type RightClickSample,
} from "./widget.ts";
import type { VectorCanvasPoint } from "../../../platform/renderer/vector-canvas-contract.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { showDropFeedback } from "../drag-drop.ts";
import { HandlerSlot, Listeners } from "../listeners.ts";

export type {
  DesignItem,
  DesignSize,
  DesignRect,
  DesignTool,
  DesignChange,
  DesignHandle,
  DesignSizing,
} from "../../design-surface-geom.ts";
/** A slot's frame id: its container's id and the slot's name. */
const SLOT_FRAME = "\u0001slot:";
const frameId = (id: string, name: string) => `${id}${SLOT_FRAME}${name}`;

/** A double-click on a selected item's resize handle — Figma's "size to
 *  content" gesture — for the axes that handle sizes. */
export interface DesignHandleDoubleClick {
  /** The item's id. */
  readonly id: string;
  /** The handle double-clicked. */
  readonly handle: DesignHandle;
  /** Whether the handle sizes the width. */
  readonly width: boolean;
  /** Whether the handle sizes the height. */
  readonly height: boolean;
}
/** A connect drag on a design surface (F16 § 8.4): Ctrl-drag or right-drag
 *  from an item pulls a rope the app binds with. Points are in the surface's
 *  frame. */
export interface DesignConnect {
  /** The item the drag started on. */
  readonly from: string;
  /** "begin" once the drag passes the threshold, "move" while it goes, "end"
   *  on release, "cancel" when the pointer is lost. */
  readonly phase: "begin" | "move" | "end" | "cancel";
  /** Where the pointer is, in pixels from the surface's left edge. */
  readonly x: number;
  /** Where the pointer is, in pixels from the surface's top edge. */
  readonly y: number;
  /** The item under the pointer (not `from`), or null. */
  readonly over: string | null;
}
/** A right-click on a design surface. */
export interface DesignContextMenu extends RightClickSample {
  /** The item under the pointer, or null for the empty surface. */
  readonly itemId: string | null;
}
type Gesture = {
  pointer: number;
  origin: { x: number; y: number };
  left: number;
  top: number;
  originals: DesignItem[];
  selection: string[];
  dragged: boolean;
  /** A move's preview offset: the old parent's origin minus the drop
   *  target's, so a proposal in the target's frame previews in the old one. */
  shift: { x: number; y: number };
  /** The container a create or move would land in (null = the surface), when
   *  it differs from where the items are now: the drop highlight. */
  target: string | null;
  /** A create's frame origin (its container's surface position). */
  frame: { x: number; y: number };
  /** Over a flow container: where the drop lands (surface coordinates of
   *  the insertion line), and where the dragged items would be. */
  insertion?: DesignRect | null;
  ghost?: DesignRect | null;
  operation:
    | { kind: "move" }
    | { kind: "resize"; handle: DesignHandle }
    | { kind: "marquee" }
    | { kind: "create"; token: string };
  change?: DesignChange;
};
const handles: readonly [DesignHandle, number, number][] = [
  ["nw", 0, 0],
  ["n", 0.5, 0],
  ["ne", 1, 0],
  ["e", 1, 0.5],
  ["se", 1, 1],
  ["s", 0.5, 1],
  ["sw", 0, 1],
  ["w", 0, 0.5],
];

/** The axes a handle sizes. */
export function handleAxes(handle: DesignHandle): { width: boolean; height: boolean } {
  return {
    width: handle !== "n" && handle !== "s",
    height: handle !== "e" && handle !== "w",
  };
}

const MODE_LABEL: Readonly<Record<SizingMode, string>> = {
  fixed: "Fixed",
  hug: "Hug",
  fill: "Fill",
};

function handleCursor(
  handle: DesignHandle,
): "ns-resize" | "ew-resize" | "nesw-resize" | "nwse-resize" {
  if (handle === "n" || handle === "s") return "ns-resize";
  if (handle === "e" || handle === "w") return "ew-resize";
  if (handle === "ne" || handle === "sw") return "nesw-resize";
  return "nwse-resize";
}

let makeSurface: <I extends DesignItem>() => DesignSurface<I>;
/** Internal (Artboard, tests): makes an empty surface. */
export function makeDesignSurface<I extends DesignItem = DesignItem>(): DesignSurface<I> {
  return makeSurface<I>();
}

/**
 * An artboard of real widgets, one per item, that the user selects, moves,
 * resizes, draws new items on and drops into containers — a designer's
 * surface. The app owns the items: every gesture is reported as an
 * `onChange` proposal, and the app commits it by giving new `designItems`. Each
 * item's widget is asked for when the item first appears (`onItemNeeded` →
 * `itemContent`) and kept while the item's id and `contentKey` stay. An
 * `Artboard` makes one (`designSurface`) and shows it as its surface.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Text
 * import "gui/tools" for Artboard
 * var surface = Artboard.new().designSurface()
 * surface.onItemNeeded {|item| surface.itemContent(item.id, Text.new(item.id)) }
 * surface.onChange {|change|
 *   if (change.type == "move") System.print("moved by %(change.dx)")
 * }
 * surface.designItems([{"id": "title", "x": 10, "y": 10, "width": 80, "height": 24}])
 * surface.selection(["title"])
 * System.print(surface.getSelection()) //> [title]
 * System.print(surface.getDesignItems()[0].width) //> 80
 * // What it returns, it takes back.
 * surface.designItems(surface.getDesignItems())
 * surface.surfaceSize(surface.getSurfaceSize())
 * System.print(surface.getSurfaceSize().width) //> 640
 * ```
 */
export class DesignSurface<T extends DesignItem = DesignItem> extends Widget {
  static {
    makeSurface = <I extends DesignItem>() => new DesignSurface<I>();
  }

  #size: DesignSize = { width: 640, height: 400 };
  #grid = 1;
  #showGrid = false;
  #snap = true;
  #minimum = 10;
  #items: readonly DesignItem[] = [];
  readonly #itemList = signal<readonly T[]>([]);
  readonly #selection = signal<readonly string[]>([]);
  #tool: DesignTool = { kind: "pointer" };
  /** Each item's wrapper by id, while its `contentKey` stays; `dispose` ends
   *  the reactive scope its content was built in. */
  #retained = new Map<
    string,
    { readonly key: string | undefined; readonly wrapper: Box; dispose: (() => void) | null }
  >();
  readonly #onItemNeeded = new HandlerSlot<(item: T) => void>();
  readonly #onSelectionChange = new Listeners<(ids: readonly string[]) => void>();
  #contents = new Map<Box, Widget>();
  /** A flow container's children sit in a row/column box: its content when
   *  that is a Box (`#flowBox`), else one laid over its content. */
  #flowLayers = new Map<Box, Box>();
  #wrappers = new Map<string, Box>();
  /** Each container item's named child containers (`itemSlot`): a widget
   *  inside its content its children sit in, and how it lays them out. */
  #slots = new Map<string, Map<string, { widget: Widget; flow: DesignFlow | null }>>();
  /** Each slot's frame (an internal item, `frameId`) and its widget. */
  #frameHosts = new Map<string, Widget>();
  /** Wrappers laid out in a flow now: one that leaves must be placed again. */
  #inFlow = new Set<Box>();
  #parents: Map<string, string | null> = new Map();
  /** The items with flowed ones at their laid-out place (see #view). */
  #viewCache: readonly DesignItem[] | null = null;
  #gridView = new VectorCanvas().absolute().left(0).top(0).noPointer();
  #itemsView = new Box().absolute().inset(0);
  #chrome = new Box().absolute().inset(0).z(1).noPointer();
  #capture = new Box().absolute().inset(0).z(2).ownsTouch();
  #overlay: Widget | null = null;
  /** A held tool's landing place (`dropPreview`). */
  #drop: DesignRect | null = null;
  /** "No items" while it has none. */
  readonly #emptyNote = new EmptyNote(
    () => this.#itemList.get().length === 0,
    (note) => this.child(note),
  );
  #gesture: Gesture | null = null;
  #interactPress = false;
  readonly #change = new Listeners<(change: DesignChange) => void>();
  readonly #activate = new Listeners<(id: string | null) => void>();
  readonly #dismiss = new Listeners<() => void>();
  readonly #gestures = new Listeners<(phase: "begin" | "end") => void>();
  readonly #contexts = new Listeners<(sample: DesignContextMenu) => void>();
  readonly #handleDoubleClicks = new Listeners<(sample: DesignHandleDoubleClick) => void>();
  readonly #previews = new Listeners<() => void>();
  readonly #connects = new Listeners<(sample: DesignConnect) => void>();
  /** A secondary-shaped press (right button, or Ctrl + primary) on an item:
   *  a connect drag once it moves, else the click it was — the context menu
   *  the platform sent meanwhile is held until then. */
  #connect: {
    pointer: number;
    from: string;
    origin: { x: number; y: number };
    left: number;
    top: number;
    ctrl: boolean;
    dragged: boolean;
    held: DesignContextMenu | null;
  } | null = null;
  /** A context menu that follows a connect drag's release (platforms that
   *  send it after the up) is not a right-click: swallowed once. */
  #swallowContext = false;
  #highlight: { ids: readonly string[]; active: string | null } = { ids: [], active: null };

  /** An empty 640×400 surface: give it `designItems`. */
  private constructor() {
    super("box");
    this.relative()
      .w(640)
      .h(400)
      .shrink(0)
      .overflow("hidden")
      .tabIndex(0)
      .semantics({ label: "Design surface" })
      .children([this.#gridView, this.#itemsView, this.#chrome, this.#capture]);
    this.#capture.onPointer((event) => this.#pointer(event));
    this.#capture.onDoubleClick((event) => {
      const rect = this.measure();
      const x = event.x - rect.left,
        y = event.y - rect.top;
      const single = this.#singleSelected();
      const handle =
        single && !single.locked && single.resizable !== false
          ? hitHandle(this.#absolute(single), x, y, 5)
          : null;
      if (single && handle) {
        const sample = { id: single.id, handle, ...handleAxes(handle) };
        for (const fn of this.#handleDoubleClicks.values()) fn(sample);
        return;
      }
      const id = this.#hit(x, y)?.id ?? null;
      for (const fn of this.#activate.values()) fn(id);
    });
    this.#capture.onRightClick((sample) => {
      if (this.#swallowContext) {
        this.#swallowContext = false;
        return;
      }
      const rect = this.measure();
      const itemId = this.#hit(sample.x - rect.left, sample.y - rect.top)?.id ?? null;
      const menu = { ...sample, itemId };
      // A press that may become a connect drag keeps its menu for its release.
      if (this.#connect && !this.#connect.dragged) {
        this.#connect.held = menu;
        return;
      }
      for (const fn of this.#contexts.values()) fn(menu);
    });
    this.onPointer((event) => {
      if (event.phase !== "down" || this.#tool.kind !== "interact") return;
      const rect = this.measure();
      const item = this.#items.find(
        (item) => this.#tool.kind === "interact" && item.id === this.#tool.id,
      );
      // The designated item's own press bubbles through its wrapper first. It
      // may lie outside the item's rectangle (an in-place editor's format bar).
      const own = this.#interactPress;
      this.#interactPress = false;
      if (own) return;
      if (!item || !this.#contains(item, event.clientX - rect.left, event.clientY - rect.top)) {
        for (const fn of this.#dismiss.values()) fn();
      }
    });
    this.own(() => {
      this.#cancel();
    });
    this.own(() => {
      for (const entry of this.#retained.values()) entry.dispose?.();
    });
    this.own(
      effect(() => {
        const items = this.#itemList.get();
        untrack(() => {
          this.#reconcile(items);
        });
      }),
    );
    this.own(
      effect(() => {
        this.#selection.get();
        untrack(() => {
          this.#paintChrome();
        });
      }),
    );
    this.#paintGrid();
  }

  /** The artboard's size, in pixels. */
  surfaceSize(size: DesignSize): this {
    if (size.width === this.#size.width && size.height === this.#size.height) return this;
    this.#size = { width: size.width, height: size.height };
    untrack(() => {
      this.w(this.#size.width).h(this.#size.height);
      this.#paintGrid();
      this.#paintChrome();
    });
    return this;
  }

  /** The artboard's size. */
  getSurfaceSize(): DesignSize {
    return { ...this.#size };
  }

  /** Follows a signal of the artboard's size (see `surfaceSize`). */
  bindSurfaceSize(value: ReadSignal<DesignSize>): this {
    return this.own(effect(() => this.surfaceSize(value.get())));
  }
  /** A selected item's resize handle was double-clicked (size to content). */
  onHandleDoubleClick(fn: (sample: DesignHandleDoubleClick) => void): this {
    this.#handleDoubleClicks.add(fn);
    return this;
  }
  #singleSelected(): DesignItem | undefined {
    const ids = this.#selection.get();
    if (ids.length !== 1) return undefined;
    const item = this.#items.find((i) => i.id === ids[0]);
    return item && this.#shown(item) ? item : undefined;
  }
  /** The grid step, in pixels, that gestures snap to (1: none). */
  grid(step: number): this {
    this.#grid = Number.isFinite(step) ? Math.max(0, step) : 1;
    this.#paintGrid();
    return this;
  }
  /** The grid step gestures snap to, in pixels. */
  getGrid(): number {
    return this.#grid;
  }
  /** Whether gestures snap to the grid step (Alt still bypasses it). Off,
   *  the dots can stay visible while moves and resizes land on any pixel. */
  snap(enabled: boolean): this {
    this.#snap = enabled;
    return this;
  }
  /** Whether gestures snap to the grid step. */
  isSnap(): boolean {
    return this.#snap;
  }
  /** Draws the grid's dots. */
  showGrid(show: boolean): this {
    this.#showGrid = show;
    this.#paintGrid();
    return this;
  }
  /** Whether the grid's dots are drawn. */
  isShowGrid(): boolean {
    return this.#showGrid;
  }
  /** The smallest a resize or a new item may make an item, in pixels. */
  minItemSize(size: number): this {
    this.#minimum = Math.max(0, size);
    return this;
  }
  /** The smallest a resize or a new item may make an item, in pixels (`minItemSize`). */
  getMinItemSize(): number {
    return this.#minimum;
  }
  /** The note shown while it has no items ("" shows none). */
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

  /** The items: one widget each, placed by its rectangle. Give a new list
   *  to commit a change; an item keeps its widget while its id and
   *  `contentKey` stay. */
  designItems(list: readonly T[]): this {
    this.#itemList.set(list);
    return this;
  }

  /** The items shown. */
  getDesignItems(): readonly T[] {
    return this.#itemList.get();
  }

  /** Follows a signal of the items (see `designItems`). */
  bindDesignItems(value: ReadSignal<readonly T[]>): this {
    return this.own(effect(() => this.designItems(value.get())));
  }

  /** An item appeared (or its `contentKey` changed) and has no widget:
   *  build it and hand it over with `itemContent(item.id, widget)`. */
  onItemNeeded(handler: (item: T) => void): this {
    this.#onItemNeeded.set(handler);
    // Items already shown (the surface still being declared) ask after the
    // current turn, once the caller's variable is assigned.
    queueMicrotask(() => {
      if (this.lifecycle !== "disposed") this.#askContent();
    });
    return this;
  }

  /** The widget of item `id` (the answer to `onItemNeeded`), replacing the
   *  one it had. It fills the item's rectangle. */
  itemContent(id: string, widget: Widget): this {
    const entry = this.#retained.get(id);
    if (!entry) return this;
    const { wrapper } = entry;
    const old = this.#contents.get(wrapper);
    if (old === widget) return this;
    // Its children were in the old content's slots: they wait in the item
    // until the new content gives its slots (`itemSlot`).
    const hadSlots = this.#slots.delete(id);
    if (old) this.#detachKeptFrom(new Set([old]));
    if (old && old.lifecycle !== "disposed") old.dispose();
    this.#contents.set(wrapper, widget);
    wrapper.replaceChildren([widget, ...wrapper.childNodes.filter((child) => child !== old)]);
    // A flow container's children move into (or out of) the new content.
    const item = this.#items.find((i) => i.id === id);
    if (hadSlots || (item?.flow && item.container)) this.#reconcile(this.#itemList.get());
    else this.#realize();
    return this;
  }

  /**
   * Makes `widget`, a part of item `id`'s content (a split's pane), the
   * container its children with `slot: name` sit in: they are drawn inside
   * it, their x/y in its frame, and a create or move dropped over it lands
   * there (the change carries `slot`). `flow` says the widget lays them out
   * itself (a toolbar), for the drop's insertion line. A child whose slot
   * was not given sits in the item's first. `itemContent` clears an item's
   * slots: give them again for the new content.
   */
  itemSlot(id: string, name: string, widget: Widget, flow?: DesignFlow): this {
    let slots = this.#slots.get(id);
    if (!slots)
      this.#slots.set(id, (slots = new Map<string, { widget: Widget; flow: DesignFlow | null }>()));
    const was = slots.get(name);
    if (was?.widget === widget && was.flow === (flow ?? null)) return this;
    if (was) this.#detachKeptFrom(new Set([was.widget]));
    slots.set(name, { widget, flow: flow ?? null });
    this.#reconcile(this.#itemList.get());
    return this;
  }

  /** Takes out of `boxes` (and anything inside them) every retained
   *  wrapper they hold, so disposing them does not dispose a kept item. */
  #detachKeptFrom(boxes: ReadonlySet<Widget>): void {
    for (const entry of this.#retained.values()) {
      const parent = entry.wrapper.parent;
      if (!parent || boxes.has(entry.wrapper)) continue;
      for (let up: WidgetNode | null = parent; up; up = up.parent)
        if (boxes.has(up as Widget)) {
          parent.remove(entry.wrapper);
          break;
        }
    }
  }

  /** The items as the surface works on them: each registered slot an
   *  internal container item inside its container (a frame the pointer
   *  drops into), and each child of a container with slots inside one. */
  #expand(items: readonly DesignItem[]): DesignItem[] {
    const byId = new Map(items.map((item) => [item.id, item]));
    const frames: DesignItem[] = [];
    this.#frameHosts = new Map();
    for (const [id, slots] of this.#slots) {
      const owner = byId.get(id);
      if (!owner) continue;
      for (const [name, { widget, flow }] of slots) {
        const frame = frameId(id, name);
        this.#frameHosts.set(frame, widget);
        frames.push({
          id: frame,
          x: 0,
          y: 0,
          width: owner.width,
          height: owner.height,
          parent: id,
          container: true,
          selectable: false,
          resizable: false,
          locked: true,
          // A slot its content hides (a TabbedPane's other pages) takes no
          // drops, and what sits in it is not hit.
          ...(widget.isVisible() ? {} : { hidden: true }),
          ...(flow ? { flow } : {}),
        });
      }
    }
    if (!frames.length) return [...items];
    const out = items.map((item) => {
      const slots = item.parent === undefined ? undefined : this.#slots.get(item.parent);
      if (
        !slots?.size ||
        !byId.has(requiredValue(item.parent, "design-surface.ts: expected item.parent"))
      )
        return item;
      const name =
        item.slot !== undefined && slots.has(item.slot)
          ? item.slot
          : requiredValue(
              slots.keys().next().value,
              "design-surface.ts: expected slots.keys().next().value",
            );
      return {
        ...item,
        parent: frameId(
          requiredValue(item.parent, "design-surface.ts: expected item.parent"),
          name,
        ),
      };
    });
    return [...out, ...frames];
  }

  /** Ask for every retained item with no widget yet (in its own reactive
   *  scope: the content lives as long as the item, longer than whatever
   *  effect asked). */
  #askContent(): void {
    const handler = this.#onItemNeeded.get();
    if (!handler) return;
    for (const item of this.#itemList.get()) {
      const entry = this.#retained.get(item.id);
      if (!entry || entry.dispose || this.#contents.has(entry.wrapper)) continue;
      root((dispose) => {
        entry.dispose = dispose;
        handler(item);
      });
    }
  }

  #reconcile(raw: readonly DesignItem[]): void {
    perfPhase("reconcile", () => {
      const items = raw;
      this.#items = items;
      if (this.#gesture?.originals.some((item) => !items.some((next) => next.id === item.id)))
        this.#cancel();
      // Kept by id while the content key stays; a new key rebuilds.
      const keys = new Map(items.map((item) => [item.id, item.contentKey]));
      const retiring = [...this.#retained]
        .filter(([id, entry]) => !keys.has(id) || keys.get(id) !== entry.key)
        .map(([, entry]) => entry.wrapper);
      // A kept item inside a retiring one (in its content's slot) is taken
      // out first: disposing the container must not dispose it.
      if (retiring.length) this.#detachKeptFrom(new Set(retiring));
      for (const [id, entry] of this.#retained) {
        if (keys.has(id) && keys.get(id) === entry.key) continue;
        perfPhase("retire", () => {
          entry.dispose?.();
          entry.wrapper.dispose();
        });
        this.#retained.delete(id);
        this.#slots.delete(id);
        this.#contents.delete(entry.wrapper);
        this.#flowLayers.delete(entry.wrapper);
        this.#inFlow.delete(entry.wrapper);
      }
      const wrappers = new Map<string, Box>();
      for (const item of items) {
        let entry = this.#retained.get(item.id);
        if (!entry) {
          const wrapper = new Box().absolute().onPointer((event) => {
            this.#interactPress = event.phase === "down";
          });
          entry = { key: item.contentKey, wrapper, dispose: null };
          this.#retained.set(item.id, entry);
        }
        wrappers.set(item.id, entry.wrapper);
      }
      // A child's wrapper sits in its container's wrapper, after the
      // container's own content: it is drawn above it, clipped to it,
      // and moves and hides with it.
      // Registered slots become frames: their children sit in them.
      const expanded = this.#expand(items);
      this.#items = expanded;
      const parents = parentsOf(expanded);
      this.#parents = parents;
      this.#wrappers = wrappers;
      this.#viewCache = null;
      // A flow container lays its children out in a row/column box: the
      // toolkit's flex layout, not ours.
      const flowing = new Set<string>();
      for (const item of items) {
        const wrapper = requiredValue(
          wrappers.get(item.id),
          "design-surface.ts: expected wrappers.get(item.id)",
        );
        if (!item.flow || !item.container) continue;
        flowing.add(item.id);
        // In flow, filling the container — or, when the container Hugs,
        // sizing it (the kernel turns Fill into Hug there).
        wrapper.flexCol();
        const own = this.#contents.get(wrapper);
        if (own instanceof Box) {
          // A Box content is the flow box, as a running form's Box is: its
          // own border and padding inset the children.
          // Its children never hold it wider than the wrapper (a Fill row
          // whose ellipsized Text is wider than the row); its height keeps
          // its content's floor, as a running form's flow box does.
          applyFlowLayout(
            own
              .relative()
              .boxBorder()
              .widthSizing(Sizing.fill({ min: 0 }))
              .heightSizing("fill"),
            item.flow,
          );
          continue;
        }
        // Any other content is drawn behind a flow box laid over it.
        let layer = this.#flowLayers.get(wrapper);
        if (!layer) {
          layer = new Box().relative().boxBorder().widthSizing("fill").heightSizing("fill");
          this.#flowLayers.set(wrapper, layer);
        }
        own?.absolute().inset(0);
        applyFlowLayout(layer, item.flow);
      }
      const frameHosts = this.#frameHosts;
      const home = (item: DesignItem): Widget => {
        const up = parents.get(item.id) ?? null;
        if (up === null) return this.#itemsView;
        const slot = frameHosts.get(up);
        if (slot) return slot;
        const wrapper = requiredValue(
          wrappers.get(up),
          "design-surface.ts: expected wrappers.get(up)",
        );
        return (flowing.has(up) && this.#flowBox(wrapper)) || wrapper;
      };
      const placedItems = expanded.filter((item) => wrappers.has(item.id));
      // Detach every wrapper that changes container first, so a swap
      // (A into B, B out of A) never builds a momentary cycle.
      for (const item of placedItems) {
        const wrapper = requiredValue(
          wrappers.get(item.id),
          "design-surface.ts: expected wrappers.get(item.id)",
        );
        if (wrapper.parent && wrapper.parent !== home(item)) wrapper.parent.remove(wrapper);
      }
      const kids = new Map<string, Box[]>();
      const top: Box[] = [];
      for (const item of placedItems) {
        const up = parents.get(item.id) ?? null;
        if (up === null)
          top.push(
            requiredValue(
              wrappers.get(item.id),
              "design-surface.ts: expected wrappers.get(item.id)",
            ),
          );
        else
          kids.set(up, [
            ...(kids.get(up) ?? []),
            requiredValue(
              wrappers.get(item.id),
              "design-surface.ts: expected wrappers.get(item.id)",
            ),
          ]);
      }
      // The surface's wrappers (anything else in a slot or a Box content
      // is the widget's own).
      const ours = new Set<WidgetNode>([...this.#retained.values()].map((e) => e.wrapper));
      perfPhase("attach", () => {
        this.#itemsView.replaceChildren(top);
        for (const item of items) {
          const wrapper = requiredValue(
            wrappers.get(item.id),
            "design-surface.ts: expected wrappers.get(item.id)",
          );
          const inner = kids.get(item.id);
          const layer = flowing.has(item.id) ? this.#flowBox(wrapper) : undefined;
          if (layer) {
            const own = this.#contents.get(wrapper);
            if (layer === own) {
              // The content's own children first, then ours.
              wrapper.replaceChildren([own]);
              const others = own.childNodes.filter((child) => !ours.has(child));
              own.replaceChildren([...others, ...(inner ?? [])]);
              // A flow box laid over an earlier content is not needed now.
              this.#flowLayers.get(wrapper)?.dispose();
              this.#flowLayers.delete(wrapper);
              continue;
            }
            wrapper.replaceChildren(own ? [own, layer] : [layer]);
            layer.replaceChildren(inner ?? []);
            continue;
          }
          if (!inner && wrapper.childNodes.length <= 1) continue;
          const own = this.#contents.get(wrapper);
          wrapper.replaceChildren([...(own ? [own] : []), ...(inner ?? [])]);
        }
        // A slot keeps its own children (a toolbar's) first, then ours.
        for (const [frame, host] of frameHosts) {
          const others = host.childNodes.filter((child) => !ours.has(child));
          host.replaceChildren([...others, ...(kids.get(frame) ?? [])]);
        }
      });
      this.#select(
        this.#selection
          .get()
          .filter((id) => raw.some((item) => item.id === id && item.selectable !== false)),
      );
      this.#realize();
    });
    this.#askContent();
  }

  /** The box a flow container's children sit in: its content when that is
   *  a Box, else the flow box laid over its content (none before either). */
  #flowBox(wrapper: Box): Box | undefined {
    const own = this.#contents.get(wrapper);
    return own instanceof Box ? own : this.#flowLayers.get(wrapper);
  }

  /** Selects the items with these ids (without reporting it). */
  selection(ids: readonly string[]): this {
    this.#selection.set([...ids]);
    return this;
  }

  /** The selected items' ids, in picking order. */
  getSelection(): readonly string[] {
    return this.#selection.get();
  }

  /** Follows a signal of the selection (see `selection`). Pair it with
   *  `onSelectionChange` to keep the signal following the user. */
  bindSelection(value: ReadSignal<readonly string[]>): this {
    return this.own(effect(() => this.selection(value.get())));
  }

  /** The user changed the selection (a click, a Shift-click, a marquee), or
   *  an item left and took its id out of it. */
  onSelectionChange(fn: (ids: readonly string[]) => void): this {
    this.#onSelectionChange.add(fn);
    return this;
  }

  /** What a press does: select and move (`pointer`), draw a new item
   *  (`create`), or hand the pointer to one item's widget (`interact`). */
  tool(next: DesignTool): this {
    if (
      next.kind !== this.#tool.kind ||
      (next.kind === "interact" && this.#tool.kind === "interact" && next.id !== this.#tool.id)
    )
      untrack(() => {
        this.#cancel();
      });
    this.#tool = { ...next };
    untrack(() => {
      this.#realize();
    });
    return this;
  }

  /** The current tool. */
  getTool(): DesignTool {
    return { ...this.#tool };
  }

  /** Follows a signal of the tool (see `tool`). */
  bindTool(value: ReadSignal<DesignTool>): this {
    return this.own(effect(() => this.tool(value.get())));
  }

  /**
   * A gesture proposes a change — a move, a resize, a new item, a drop into
   * a container. Nothing moves until the app gives new `designItems`.
   */
  onChange(fn: (change: DesignChange) => void): this {
    this.#change.add(fn);
    return this;
  }

  /** Place a tool dropped on this surface at its default size: x and y are
   *  in the surface's own pixels (a Drop sample's). It lands where
   *  `dropPreview` showed it. */
  createAt(token: string, x: number, y: number): boolean {
    this.dropPreview(null);
    const place = this.#placeAt(x, y);
    if (!place) return false;
    // A drop into a slot's frame is a drop into its container's slot.
    const into = place.parent === null ? undefined : this.#frameOwner(place.parent);
    const change: DesignChange = {
      type: "create",
      token,
      x: place.x,
      y: place.y,
      width: 0,
      height: 0,
      dragged: false,
      ...(into
        ? { parent: into.id, slot: into.slot }
        : place.parent === null
          ? {}
          : { parent: place.parent }),
      ...(place.index === undefined ? {} : { index: place.index }),
    };
    for (const fn of this.#change.values()) fn(change);
    return true;
  }

  /**
   * Shows where a tool held over the surface would land (a drag from a tool
   * palette): a box of the given size at the place `createAt(token, x, y)`
   * would put it — snapped, inside the container under the point and kept
   * within it, or as an insertion line in a row or column. x and y are the point in the
   * surface's own pixels (a DragOver sample's), width and height the size
   * the new item will have; null clears it.
   */
  dropPreview(preview: DesignRect | null): this {
    const was = this.#drop;
    this.#drop = preview ? { ...preview } : null;
    // The landing box stands in for the drag's own outline.
    showDropFeedback(this, this.#drop !== null);
    if (
      was?.x !== this.#drop?.x ||
      was?.y !== this.#drop?.y ||
      was?.width !== this.#drop?.width ||
      was?.height !== this.#drop?.height
    )
      this.#paintChrome();
    return this;
  }

  /** The drop being previewed (see `dropPreview`), or null. */
  getDropPreview(): DesignRect | null {
    return this.#drop ? { ...this.#drop } : null;
  }

  /** Where a tool dropped at surface point (x, y) lands: the innermost
   *  container under it (null: the surface) and, in that container's frame,
   *  the snapped top-left; in a row or column, the index and its line. */
  #placeAt(
    x: number,
    y: number,
  ): {
    parent: string | null;
    x: number;
    y: number;
    index?: number;
    line: DesignRect | null;
  } | null {
    const bounds = this.#bounds();
    if (x < 0 || y < 0 || x > bounds.width || y > bounds.height) return null;
    const parent = dropTarget(this.#view(), x, y)?.id ?? null;
    const origin = this.#originOf(parent);
    const frame = this.#frameOf(parent);
    const grid = this.#snap ? this.#grid : 1;
    const flow = parent === null ? null : this.#flowDrop(parent, x, y, new Set());
    return {
      parent,
      x: Math.max(0, Math.min(frame.width, snap(x - origin.x, grid))),
      y: Math.max(0, Math.min(frame.height, snap(y - origin.y, grid))),
      ...(flow ? { index: flow.index } : {}),
      line: flow?.line ?? null,
    };
  }

  /** An item was double-clicked (null: the empty surface). */
  onActivate(fn: (id: string | null) => void): this {
    this.#activate.add(fn);
    return this;
  }

  /** A press landed outside the `interact` item: leave it. */
  onDismiss(fn: () => void): this {
    this.#dismiss.add(fn);
    return this;
  }

  /** A drag gesture began or ended (an app batches its undo steps). */
  onGesture(fn: (phase: "begin" | "end") => void): this {
    this.#gestures.add(fn);
    return this;
  }

  /** The surface was right-clicked, over an item or not. */
  onContextMenu(fn: (sample: DesignContextMenu) => void): this {
    this.#contexts.add(fn);
    return this;
  }

  /** A drag is previewing: the items it moves or resizes sit where
   *  `previewed()` says, not where they are stored (a layer that follows
   *  them live — the cords — re-places on it). */
  onPreview(fn: () => void): this {
    this.#previews.add(fn);
    return this;
  }

  /** `placed()`, with a drag's preview applied: the items it moves or
   *  resizes carry the rectangle they show at this moment. */
  previewed(): readonly DesignItem[] {
    this.#viewCache = null;
    return this.#view()
      .filter((item) => !this.#frameHosts.has(item.id))
      .map((item) => this.#outside({ ...item, ...this.#preview(item) }));
  }

  /** A connect drag (F16 § 8.4): a Ctrl-drag or right-button drag from an
   *  item, past the drag threshold, reported as it begins, moves and ends.
   *  A Ctrl-click that does not drag selects as a click does; a right-click
   *  that does not drag opens the context menu on release. */
  onConnect(fn: (sample: DesignConnect) => void): this {
    this.#connects.add(fn);
    return this;
  }

  /** Rings the items that could take what a connect drag carries (its
   *  valid targets); `active` is the one under the pointer, drawn brighter.
   *  An empty list clears them. */
  highlight(ids: readonly string[], active: string | null = null): this {
    this.#highlight = { ids: [...ids], active };
    this.#paintChrome();
    return this;
  }

  /** A layer above the artboard's own chrome and capture layer, filling the
   *  surface — for a designer MODE that takes over the pointer (a tab-order
   *  view numbering the items). While it is set, it receives every press;
   *  the caller maps positions to items itself. `null` removes it (the
   *  widget is disposed). */
  /** Items as laid out. A child of a flow container carries the rectangle
   *  its container measured, in that container's frame; every other item is
   *  unchanged. An overlay that hit-tests or positions against the artboard
   *  (tab order) uses this — a flowed child's stored x/y is not where it sits. */
  placed(): readonly DesignItem[] {
    this.#viewCache = null;
    return this.#view()
      .filter((item) => !this.#frameHosts.has(item.id))
      .map((item) => this.#outside(item));
  }

  /** An item as the caller wrote it: a child of a slot's frame is the
   *  container's, in that slot. */
  #outside<I extends DesignItem>(item: I): I {
    const up = item.parent === undefined ? undefined : this.#frameOwner(item.parent);
    return up ? { ...item, parent: up.id, slot: up.slot } : item;
  }
  /** The container and slot of a slot's frame id; undefined for any other. */
  #frameOwner(id: string): { id: string; slot: string } | undefined {
    if (!this.#frameHosts.has(id)) return undefined;
    const at = id.lastIndexOf(SLOT_FRAME);
    return { id: id.slice(0, at), slot: id.slice(at + SLOT_FRAME.length) };
  }

  /** A layer over the surface that takes every press (a designer mode, a
   *  tab-order view); null removes it, disposing it. */
  overlay(widget: Widget | null): this {
    if (this.#overlay === widget) return this;
    this.#overlay?.dispose();
    this.#overlay = widget;
    if (widget) this.child(widget.absolute().inset(0).z(3));
    return this;
  }

  #select(ids: readonly string[]): void {
    const current = this.#selection.get();
    if (current.length === ids.length && current.every((id, i) => id === ids[i])) return;
    const next = [...ids];
    this.#selection.set(next);
    for (const fn of this.#onSelectionChange.values()) fn(next);
  }

  #contains(item: DesignItem, x: number, y: number): boolean {
    const rect = this.#absolute(item);
    return x >= rect.x && y >= rect.y && x <= rect.x + rect.width && y <= rect.y + rect.height;
  }
  #hit(x: number, y: number): DesignItem | undefined {
    // Ignore nonselectable content, including full-surface decoration layers.
    // Nested items: the innermost, topmost one under the point.
    const view = this.#view();
    const hit = hitItem(view, x, y);
    return hit && this.#items.find((item) => item.id === hit.id);
  }
  /** Whether the item's container lays it out (so its x/y mean nothing). */
  #flowed(id: string): boolean {
    const up = this.#parents.get(id) ?? null;
    return up !== null && !!this.#items.find((item) => item.id === up)?.flow;
  }
  /** The items as laid out: a flowed item (and so everything inside it)
   *  takes the place its row/column gave it, measured, in its container's
   *  frame. A surface with no flow container is its items, unmeasured. */
  #view(): readonly DesignItem[] {
    if (this.#viewCache) return this.#viewCache;
    // Laid out by something other than its width/height: in a flow, or
    // Hugging its content.
    const flowed = this.#items.filter((item) => {
      // A slot's frame is where its widget was laid out.
      if (this.#frameHosts.has(item.id)) return true;
      if (this.#flowed(item.id)) return true;
      // Stretched across its slot's frame: as big as the frame laid out.
      const stretch = this.#slotFill(item);
      if (stretch.width || stretch.height) return true;
      const modes = this.#layoutModes(item);
      return modes.width === "hug" || modes.height === "hug";
    });
    if (!flowed.length) return (this.#viewCache = this.#items);
    const place = new Map<string, DesignRect>();
    for (const item of flowed) {
      const box = this.#wrappers.get(item.id) ?? this.#frameHosts.get(item.id);
      const up = this.#parents.get(item.id) ?? null;
      const parent =
        up === null ? this.#itemsView : (this.#frameHosts.get(up) ?? this.#wrappers.get(up));
      if (!box || !parent || box.lifecycle !== "mounted") continue;
      const at = box.measure();
      const from = parent.measure();
      // Not laid out yet: keep the stored rectangle rather than a 0×0.
      if (at.width <= 0 && at.height <= 0) continue;
      place.set(item.id, {
        x: at.left - from.left,
        y: at.top - from.top,
        width: at.width,
        height: at.height,
      });
    }
    return (this.#viewCache = this.#items.map((item) => {
      const rect = place.get(item.id);
      return rect ? { ...item, ...rect } : item;
    }));
  }
  #viewed(id: string): DesignItem | undefined {
    return this.#view().find((item) => item.id === id);
  }
  /** The item's (previewed) rectangle in surface coordinates. */
  #absolute(item: DesignItem): DesignRect {
    // A Hug item on the surface itself sits where it was measured.
    if ((this.#parents.get(item.id) ?? null) === null)
      return this.#preview(this.#viewed(item.id) ?? item);
    return absoluteRect(this.#view(), item.id, (i) => this.#preview(i), this.#parents) ?? item;
  }
  /** A container's frame: its own box, from its top-left; the surface's. */
  #frameOf(id: string | null): DesignRect {
    if (id === null) return this.#bounds();
    const item = this.#viewed(id);
    return item ? { x: 0, y: 0, width: item.width, height: item.height } : this.#bounds();
  }
  #originOf(id: string | null): { x: number; y: number } {
    if (id === null) return { x: 0, y: 0 };
    const rect = absoluteRect(this.#view(), id, (i) => i, this.#parents);
    return rect ? { x: rect.x, y: rect.y } : { x: 0, y: 0 };
  }
  /** Where a drop at surface point (x, y) lands in flow container `id`:
   *  the index among its children that are not moving, and the line. */
  #flowDrop(
    id: string,
    x: number,
    y: number,
    moving: ReadonlySet<string>,
  ): { index: number; line: DesignRect } | null {
    const container = this.#viewed(id);
    if (!container?.flow) return null;
    const origin = this.#originOf(id);
    const kids = this.#view().filter(
      (item) => this.#parents.get(item.id) === id && !moving.has(item.id) && !item.hidden,
    );
    const index = flowIndex(kids, container.flow.direction, { x: x - origin.x, y: y - origin.y });
    const line = flowInsertion(kids, container.flow, container, index);
    return { index, line: { ...line, x: line.x + origin.x, y: line.y + origin.y } };
  }
  /** Hidden itself or inside something hidden. */
  #shown(item: DesignItem): boolean {
    for (let id: string | null = item.id; id !== null; id = this.#parents.get(id) ?? null)
      if (this.#items.find((i) => i.id === id)?.hidden) return false;
    return true;
  }
  #bounds(): DesignRect {
    return { x: 0, y: 0, ...this.#size };
  }
  /** Placed at x/y. A positioned item that Fills already has its stretched
   *  rectangle, unless it `stretch`es across its slot's frame on that axis
   *  (`#slotFill`): then its far inset is its leading one. One that Hugs
   *  sizes to its content. */
  #position(
    wrapper: Box,
    item: DesignItem,
    rect: DesignRect,
    modes: DesignModes,
    stretch: { width: boolean; height: boolean },
  ): void {
    const axis = (mode: SizingMode, size: number, fills: boolean, min: number | undefined) =>
      fills
        ? Sizing.fill({ min: Math.max(0, min ?? 0) })
        : mode === "hug"
          ? Sizing.hug()
          : Sizing.fixed(size);
    widgetKernel(
      wrapper
        .left(rect.x)
        .top(rect.y)
        .right(stretch.width ? rect.x : "auto")
        .bottom(stretch.height ? rect.y : "auto"),
    ).sizing({
      width: axis(modes.width, rect.width, stretch.width, item.minWidth),
      height: axis(modes.height, rect.height, stretch.height, item.minHeight),
    });
  }
  /** A flowed child: in the row/column, sized per axis by its sizing. */
  #flowItem(wrapper: Box, rect: DesignRect, modes: DesignModes, span?: number): void {
    wrapper.relative().left("auto").top("auto");
    // Only a grid's child spans (`span` is undefined elsewhere). Yoga refuses a
    // span that is not a whole number of at least one, so anything else is one.
    const kernel = widgetKernel(wrapper);
    const spanned = span !== undefined && Number.isInteger(span) && span > 1 ? span : undefined;
    if (kernel.state.layout.columnSpan !== spanned) kernel.layout({ columnSpan: spanned });
    widgetKernel(wrapper).sizing({
      width: axisSizing(modes.width, rect.width),
      height: axisSizing(modes.height, rect.height),
    });
  }
  /** The modes the layout realizes: a container whose children are placed
   *  (not a flow) cannot size to them, so its caller gives it the size its
   *  Hug means and it is laid out Fixed. */
  #layoutModes(item: DesignItem): DesignModes {
    const modes = this.#modes(item);
    if (!item.container || item.flow) return modes;
    return {
      width: modes.width === "hug" ? "fixed" : modes.width,
      height: modes.height === "hug" ? "fixed" : modes.height,
    };
  }
  /** The item's modes, with the axes a resize in progress is sizing Fixed. */
  #modes(item: DesignItem): DesignModes {
    const modes = { width: item.sizing?.width ?? "fixed", height: item.sizing?.height ?? "fixed" };
    const change = this.#gesture?.change;
    if (change?.type === "resize" && change.id === item.id) {
      const axes = handleAxes(change.handle);
      if (axes.width) modes.width = "fixed";
      if (axes.height) modes.height = "fixed";
    }
    return modes;
  }
  #realize(): void {
    if (this.#gesture?.dragged) for (const fn of this.#previews.values()) fn();
    const interacting = this.#tool.kind === "interact";
    // The designated item may need room outside the artboard (an in-place
    // editor's format bar); nothing else can overflow while it has the input.
    this.overflow(interacting ? "visible" : "hidden");
    this.#capture.pointerEvents(interacting ? "none" : "auto");
    // The items layer stays hit-testable. Skia treats an ancestor with
    // `pointerEvents: "none"` as making the whole subtree ineligible, so the
    // active child cannot opt back in. Inactive children are already `none`,
    // and the capture layer still wins while it is the pointer target.
    this.#itemsView.pointerEvents("auto");
    for (const item of this.#items) {
      const wrapper = this.#retained.get(item.id)?.wrapper;
      if (!wrapper) continue;
      const active = this.#tool.kind === "interact" && this.#tool.id === item.id;
      perfPhase("inert-policy", () =>
        wrapper
          .inert(!active)
          .pointerEvents(active ? "auto" : "none")
          .hidden(item.hidden === true),
      );
      // A container clips what is drawn into it.
      if (item.container) wrapper.overflow("hidden");
      const up = this.#parents.get(item.id) ?? null;
      const flow = up === null ? undefined : this.#items.find((i) => i.id === up)?.flow;
      if (flow) {
        this.#flowItem(
          wrapper,
          this.#preview(item),
          this.#layoutModes(item),
          flow.direction === "grid" ? item.span : undefined,
        );
        this.#inFlow.add(wrapper);
        continue;
      }
      // Out of a Row/Column (onto the surface or into a frame): placed again.
      if (this.#inFlow.delete(wrapper))
        widgetKernel(
          wrapper.absolute().flexNone().alignSelf("auto").minW("auto").minH("auto"),
        ).layout({ columnSpan: undefined });
      // A move drags the size it was laid out at (its gesture's original).
      const change = this.#gesture?.change;
      const moving = change?.type === "move" && change.ids.includes(item.id);
      this.#position(
        wrapper,
        item,
        this.#preview(item),
        this.#layoutModes(item),
        moving ? { width: false, height: false } : this.#slotFill(item),
      );
    }
    this.#viewCache = null;
    this.#paintChrome();
  }
  /** The axes a placed item stretches across its slot's frame on. A slot
   *  has no designed size (a dock panel's body is the panel less its
   *  header), so a stored rectangle cannot say how big Fill is there: a
   *  Fill axis keeps its leading inset at the far edge too, as the running
   *  form places it, and the frame's laid-out size decides. */
  #slotFill(item: DesignItem): { width: boolean; height: boolean } {
    const up = this.#parents.get(item.id) ?? null;
    const frame = up === null ? undefined : this.#items.find((i) => i.id === up);
    if (!frame || frame.flow || !this.#frameHosts.has(frame.id))
      return { width: false, height: false };
    const modes = this.#layoutModes(item);
    return { width: modes.width === "fill", height: modes.height === "fill" };
  }
  #preview(item: DesignItem): DesignRect {
    const change = this.#gesture?.change;
    const original = this.#gesture?.originals.find((source) => source.id === item.id);
    if (change?.type === "resize" && change.id === item.id) return change;
    const shift = this.#gesture?.shift ?? { x: 0, y: 0 };
    if (change?.type === "move" && original && change.ids.includes(item.id))
      return {
        ...original,
        x: original.x + change.dx - shift.x,
        y: original.y + change.dy - shift.y,
      };
    return item;
  }
  #paintChrome(): void {
    perfPhase("overlay", () => {
      this.#buildChrome();
    });
  }
  #buildChrome(): void {
    while (this.#chrome.childNodes.length) {
      const child = this.#chrome.childNodes[0];
      if (!child) break;
      child.dispose();
    }
    if (this.#tool.kind === "interact") return;
    for (const id of this.#highlight.ids) {
      const item = this.#viewed(id);
      if (!item || !this.#shown(item)) continue;
      const rect = this.#absolute(item);
      const active = id === this.#highlight.active;
      this.#chrome.child(
        new Box()
          .absolute()
          .left(rect.x - 3)
          .top(rect.y - 3)
          .w(rect.width + 6)
          .h(rect.height + 6)
          .rounded(4)
          .border(accentColor(active ? 1 : 0.45), 2)
          .background(accentColor(active ? 0.12 : 0.04))
          .noPointer(),
      );
    }
    const selected = this.#items.filter(
      (item) => this.#selection.get().includes(item.id) && this.#shown(item),
    );
    const gesture = this.#gesture;
    if (gesture && gesture.target != null && gesture.dragged) {
      // Where a create or move will land when it is not the items' own frame.
      const item = this.#viewed(gesture.target);
      if (item) {
        const rect = absoluteRect(this.#view(), item.id, (i) => i, this.#parents) ?? item;
        this.#chrome.child(
          new Box()
            .absolute()
            .left(rect.x)
            .top(rect.y)
            .w(rect.width)
            .h(rect.height)
            .border(accentColor(), 2)
            .noPointer(),
        );
      }
    }
    if (gesture?.insertion && gesture.dragged) {
      const line = gesture.insertion;
      this.#chrome.child(
        new Box()
          .absolute()
          .left(line.x)
          .top(line.y)
          .w(line.width)
          .h(line.height)
          .background(accentColor())
          .noPointer(),
      );
    }
    if (gesture?.ghost && gesture.dragged) {
      const ghost = gesture.ghost;
      this.#chrome.child(
        new Box()
          .absolute()
          .left(ghost.x)
          .top(ghost.y)
          .w(ghost.width)
          .h(ghost.height)
          .border(accentColor(0.6), 1, "dashed")
          .noPointer(),
      );
    }
    const drop = this.#drop ? this.#placeAt(this.#drop.x, this.#drop.y) : null;
    if (drop && this.#drop) {
      // A held tool: the container it would land in, then the line in a row
      // or column, or the box it would be at its default size.
      if (drop.parent !== null) {
        const box = this.#viewed(drop.parent);
        const rect = box && (absoluteRect(this.#view(), box.id, (i) => i, this.#parents) ?? box);
        if (rect)
          this.#chrome.child(
            new Box()
              .absolute()
              .left(rect.x)
              .top(rect.y)
              .w(rect.width)
              .h(rect.height)
              .border(accentColor(), 2)
              .noPointer(),
          );
      }
      if (drop.line)
        this.#chrome.child(
          new Box()
            .absolute()
            .left(drop.line.x)
            .top(drop.line.y)
            .w(drop.line.width)
            .h(drop.line.height)
            .background(accentColor())
            .noPointer(),
        );
      else {
        // Kept inside its container, as a new item is.
        const origin = this.#originOf(drop.parent);
        const frame = this.#frameOf(drop.parent);
        const width = Math.max(1, Math.min(this.#drop.width, frame.width));
        const height = Math.max(1, Math.min(this.#drop.height, frame.height));
        this.#chrome.child(
          new Box()
            .absolute()
            .left(origin.x + Math.max(0, Math.min(drop.x, frame.width - width)))
            .top(origin.y + Math.max(0, Math.min(drop.y, frame.height - height)))
            .w(width)
            .h(height)
            .border(accentColor(), 1, "dashed")
            .background(accentColor(0.1))
            .noPointer(),
        );
      }
    }
    for (const item of selected) {
      const rect = this.#absolute(item);
      this.#chrome.child(
        new Box()
          .absolute()
          .left(rect.x - 2)
          .top(rect.y - 2)
          .w(rect.width + 4)
          .h(rect.height + 4)
          .border(accentColor(), 1, "dashed")
          .noPointer(),
      );
      if (selected.length === 1 && !item.locked && item.resizable !== false) {
        for (const [handle, x, y] of handles)
          this.#chrome.child(
            new Box()
              .absolute()
              .left(rect.x + rect.width * x - 4)
              .top(rect.y + rect.height * y - 4)
              .w(8)
              .h(8)
              .background(accentColor())
              .cursor(handleCursor(handle))
              .noPointer(),
          );
      }
    }
    // Figma's size readout: under a lone selected item, its width and height
    // — a number when Fixed, the mode's name when Hug or Fill. A selected
    // container shows its children's modes the same way, smaller.
    const lone = selected.length === 1 ? selected[0] : undefined;
    if (lone?.sizing && !(gesture?.dragged && gesture.operation.kind === "move")) {
      const rect = this.#absolute(lone);
      const badge = sizeBadge(rect, this.#modes(lone), false);
      // No room below the item (it reaches the artboard's bottom): inside it.
      if (rect.y + rect.height + 24 > this.#size.height)
        badge.top(Math.max(0, rect.y + rect.height - 22));
      this.#chrome.child(badge);
      if (lone.container)
        for (const child of this.#items) {
          if (this.#parents.get(child.id) !== lone.id || !this.#shown(child) || !child.sizing)
            continue;
          const modes = this.#modes(child);
          if (modes.width === "fixed" && modes.height === "fixed") continue;
          this.#chrome.child(sizeBadge(this.#absolute(child), modes, true));
        }
    }
    if (gesture?.operation.kind === "marquee" || gesture?.operation.kind === "create") {
      const change = gesture.change;
      if (change?.type === "create")
        this.#chrome.child(
          new SelectionMarquee().frame(
            change.x + gesture.frame.x,
            change.y + gesture.frame.y,
            change.width,
            change.height,
          ),
        );
    }
  }
  // The dots are one path (a 1×1 square each) on a vector canvas: a single
  // node, and the theme colour stays a token the renderer resolves, so a
  // dark-mode or accent change repaints them.
  #paintGrid(): void {
    const { width, height } = this.#size;
    const dots: (readonly VectorCanvasPoint[])[] = [];
    if (this.#showGrid && this.#grid > 0) {
      const step = Math.max(2, this.#grid);
      for (let y = 0; y < height; y += step)
        for (let x = 0; x < width; x += step)
          dots.push([
            { x, y },
            { x: x + 1, y },
            { x: x + 1, y: y + 1 },
            { x, y: y + 1 },
          ]);
    }
    this.#gridView
      .w(width)
      .h(height)
      .hidden(!this.#showGrid)
      .scene({
        width,
        height,
        appearance: "plain",
        content: dots.length
          ? [{ kind: "path", rings: dots, paint: { type: "solid", color: foregroundColor(0.25) } }]
          : [],
        overlay: [],
      });
  }
  #cancel(): void {
    const gesture = this.#gesture;
    if (!gesture) return;
    this.#gesture = null;
    this.#capture.releasePointer(gesture.pointer);
    if (gesture.operation.kind === "marquee") this.#select(gesture.selection);
    this.w(this.#size.width).h(this.#size.height);
    this.#realize();
    for (const fn of this.#gestures.values()) fn("end");
  }
  #pointer(event: PointerSample) {
    if (this.#tool.kind === "interact") return;
    const connecting = this.#connectPointer(event);
    if (connecting !== undefined) return connecting;
    if (event.phase === "down") {
      if (event.button !== 0 || this.#gesture) return;
      // Take keyboard focus without scrolling: on a surface taller than its
      // scroller (a stack on an Artboard), a focus scroll would move the
      // surface under the pointer between the press and the gesture.
      this.focus(true);
      this.#viewCache = null;
      const bounds = this.measure();
      const x = event.clientX - bounds.left,
        y = event.clientY - bounds.top;
      const selection = [...this.#selection.get()];
      const selected = this.#items.filter(
        (item) => selection.includes(item.id) && this.#shown(item),
      );
      const single = selected.length === 1 ? selected[0] : undefined;
      const handle =
        single && !single.locked && single.resizable !== false
          ? hitHandle(this.#absolute(single), x, y, event.pointerType === "touch" ? 12 : 5)
          : null;
      let operation: Gesture["operation"];
      if (this.#tool.kind === "create") operation = { kind: "create", token: this.#tool.token };
      else if (handle) operation = { kind: "resize", handle };
      else {
        const hit = this.#hit(x, y);
        if (hit) {
          if (event.modifiers.shift)
            this.#select(
              selection.includes(hit.id)
                ? selection.filter((id) => id !== hit.id)
                : [...selection, hit.id],
            );
          else if (!selection.includes(hit.id)) this.#select([hit.id]);
          if (hit.locked || !this.#selection.get().includes(hit.id)) {
            this.#paintChrome();
            return { type: "prevent-default" } as const;
          }
          operation = { kind: "move" };
        } else {
          if (!event.modifiers.shift) this.#select([]);
          operation = { kind: "marquee" };
        }
      }
      const moving = this.#items.filter(
        (item) => this.#selection.get().includes(item.id) && !item.locked && onSurface(item),
      );
      // A container moving carries its children: a selected child of a
      // moving container is not moved twice.
      const originals = moving.filter(
        (item) =>
          !moving.some(
            (other) => other.id !== item.id && isWithin(this.#parents, item.id, other.id),
          ),
      );
      // A create lands in the innermost container under the press.
      const into =
        operation.kind === "create" ? (dropTarget(this.#view(), x, y)?.id ?? null) : null;
      this.#gesture = {
        pointer: event.pointerId,
        origin: { x, y },
        left: bounds.left,
        top: bounds.top,
        // Flowed items start where their row/column laid them out.
        originals: (operation.kind === "resize" ? moving : originals).map((item) => ({
          ...(this.#viewed(item.id) ?? item),
        })),
        selection: event.modifiers.shift ? selection : [],
        dragged: false,
        shift: { x: 0, y: 0 },
        target: into,
        frame: this.#originOf(into),
        operation,
      };
      this.#capture.capturePointer(event.pointerId);
      for (const fn of this.#gestures.values()) fn("begin");
      this.#paintChrome();
      return { type: "prevent-default" } as const;
    }
    const gesture = this.#gesture;
    if (!gesture || event.pointerId !== gesture.pointer) return;
    if (event.phase === "cancel") {
      this.#cancel();
      return;
    }
    if (event.phase !== "move" && event.phase !== "up") return;
    const dx = event.clientX - gesture.left - gesture.origin.x;
    const dy = event.clientY - gesture.top - gesture.origin.y;
    gesture.dragged ||= Math.abs(dx) + Math.abs(dy) >= 3;
    const grid = event.modifiers.alt || !this.#snap ? 0 : this.#grid;
    const operation = gesture.operation;
    if (operation.kind === "move" && gesture.originals.length) {
      const anchor = gesture.originals[0];
      if (!anchor) return;
      // Items that share a container may leave it: the innermost container
      // under the pointer that is not moving becomes their parent, and the
      // proposal is in its frame. A selection across containers keeps each
      // item in its own parent, and the delta is one each of those frames allows.
      const from = this.#parents.get(anchor.id) ?? null;
      const shared = gesture.originals.every(
        (item) => (this.#parents.get(item.id) ?? null) === from,
      );
      if (!shared) {
        // Each item stays in its own frame. One parent-bounds clamp would
        // treat unrelated coordinates as a single group and freeze the drag.
        const proposedX = dx ? snap(anchor.x + dx, grid) - anchor.x : 0;
        const proposedY = dy ? snap(anchor.y + dy, grid) - anchor.y : 0;
        const clamped = clampSharedDelta(
          gesture.originals.map((item) => ({
            item,
            bounds: this.#frameOf(this.#parents.get(item.id) ?? null),
          })),
          proposedX,
          proposedY,
        );
        gesture.insertion = null;
        gesture.ghost = null;
        gesture.shift = { x: 0, y: 0 };
        gesture.target = null;
        gesture.change = {
          type: "move",
          ids: gesture.originals.map((item) => item.id),
          dx: clamped.dx,
          dy: clamped.dy,
        };
      } else {
        const px = gesture.origin.x + dx,
          py = gesture.origin.y + dy;
        const movingIds = new Set(gesture.originals.map((item) => item.id));
        const over = dropTarget(this.#view(), px, py, movingIds)?.id ?? null;
        const drop = over === null ? null : this.#flowDrop(over, px, py, movingIds);
        gesture.insertion = drop?.line ?? null;
        gesture.ghost = null;
        if (drop) {
          // Into (or within) a row/column: a place among its children. The
          // items stay put until the drop; a dashed box follows the pointer.
          const start = absoluteRect(this.#view(), anchor.id, (i) => i, this.#parents) ?? anchor;
          gesture.ghost = { ...start, x: start.x + dx, y: start.y + dy };
          gesture.shift = { x: 0, y: 0 };
          gesture.target = over;
          gesture.change = {
            type: "move",
            ids: gesture.originals.map((item) => item.id),
            dx: 0,
            dy: 0,
            parent: over,
            index: drop.index,
          };
          this.#realize();
          return this.#finish(event, gesture, operation);
        }
        const old = this.#originOf(from);
        const next = this.#originOf(over);
        const shift = { x: next.x - old.x, y: next.y - old.y };
        const framed = gesture.originals.map((item) => ({
          ...item,
          x: item.x - shift.x,
          y: item.y - shift.y,
        }));
        const start = requiredItem(framed, 0);
        const frame = this.#frameOf(over);
        const clamped = clampMove(
          framed,
          dx || over !== from ? snap(start.x + dx, grid) - start.x : 0,
          dy || over !== from ? snap(start.y + dy, grid) - start.y : 0,
          frame,
        );
        // Too big for the container it lands in (a narrow pane): at its
        // near edge, rather than wherever it was in the old frame.
        const moved =
          over === from
            ? clamped
            : clamped.map((item) => ({
                ...item,
                x: item.width > frame.width ? 0 : item.x,
                y: item.height > frame.height ? 0 : item.y,
              }));
        const firstMoved = moved[0];
        if (!firstMoved) return;
        gesture.shift = { x: -shift.x, y: -shift.y };
        gesture.target = over !== from ? over : null;
        gesture.change = {
          type: "move",
          ids: gesture.originals.map((item) => item.id),
          dx: firstMoved.x - anchor.x,
          dy: firstMoved.y - anchor.y,
          ...(over !== from ? { parent: over } : {}),
          // Out of a row/column: where each lands, since its stored x/y never
          // said where it was laid out.
          ...(over !== from && this.#flowed(anchor.id)
            ? { positions: moved.map((item) => ({ id: item.id, x: item.x, y: item.y })) }
            : {}),
        };
      }
    } else if (operation.kind === "resize" && gesture.originals[0]) {
      const rect = applyResize(operation.handle, gesture.originals[0], dx, dy, {
        min: this.#minimum,
        bounds: this.#frameOf(this.#parents.get(gesture.originals[0].id) ?? null),
        snap: grid,
      });
      gesture.change = {
        type: "resize",
        id: rect.id,
        handle: operation.handle,
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
      };
    } else if (operation.kind === "create" || operation.kind === "marquee") {
      // In the frame of the container the create lands in (the surface for a
      // marquee, and for any flat surface).
      const frame = this.#frameOf(gesture.target);
      const ox = gesture.frame.x,
        oy = gesture.frame.y;
      const x1 = Math.max(0, Math.min(frame.width, snap(gesture.origin.x - ox, grid)));
      const y1 = Math.max(0, Math.min(frame.height, snap(gesture.origin.y - oy, grid)));
      const x2 = Math.max(0, Math.min(frame.width, snap(gesture.origin.x - ox + dx, grid)));
      const y2 = Math.max(0, Math.min(frame.height, snap(gesture.origin.y - oy + dy, grid)));
      gesture.change = {
        type: "create",
        token: operation.kind === "create" ? operation.token : "",
        x: Math.min(x1, x2),
        y: Math.min(y1, y2),
        width:
          operation.kind === "create" && gesture.dragged
            ? Math.min(frame.width - Math.min(x1, x2), Math.max(this.#minimum, Math.abs(x2 - x1)))
            : Math.abs(x2 - x1),
        height:
          operation.kind === "create" && gesture.dragged
            ? Math.min(frame.height - Math.min(y1, y2), Math.max(this.#minimum, Math.abs(y2 - y1)))
            : Math.abs(y2 - y1),
        dragged: gesture.dragged,
        ...(gesture.target !== null ? { parent: gesture.target } : {}),
      };
      if (operation.kind === "create" && gesture.target !== null) {
        const drop = this.#flowDrop(
          gesture.target,
          gesture.origin.x + dx,
          gesture.origin.y + dy,
          new Set(),
        );
        gesture.insertion = drop?.line ?? null;
        if (drop) gesture.change = { ...gesture.change, index: drop.index };
      }
      if (operation.kind === "marquee")
        this.#select([
          ...new Set([
            ...gesture.selection,
            // The marquee sweeps the surface's own items; what is inside a
            // container is reached by clicking it.
            ...marqueeHits(
              this.#items.filter((item) => (this.#parents.get(item.id) ?? null) === null),
              gesture.change,
            ).map((item) => item.id),
          ]),
        ]);
    }
    this.#realize();
    return this.#finish(event, gesture, operation);
  }
  /** The connect drag's own pointer handling (F16 § 8.4). A right-button or
   *  Ctrl + primary press on an item is held: moved past the threshold it is
   *  a connect drag (begin / move / end, the item under the pointer as
   *  `over`); released in place it is the click it looked like — a Ctrl-click
   *  selects, a right-click opens the menu the platform sent meanwhile.
   *  Undefined when the event is not the connect's. */
  #connectPointer(event: PointerSample): { type: "prevent-default" } | undefined {
    if (event.phase === "down") {
      if (this.#gesture || this.#connect) return undefined;
      const secondary = event.button === 2 || (event.button === 0 && event.modifiers.ctrl);
      if (!secondary) return undefined;
      const bounds = this.measure();
      const x = event.clientX - bounds.left,
        y = event.clientY - bounds.top;
      const hit = this.#hit(x, y);
      if (!hit) return undefined;
      this.focus(true);
      this.#connect = {
        pointer: event.pointerId,
        from: hit.id,
        origin: { x, y },
        left: bounds.left,
        top: bounds.top,
        ctrl: event.button === 0,
        dragged: false,
        held: null,
      };
      this.#capture.capturePointer(event.pointerId);
      return { type: "prevent-default" };
    }
    const connect = this.#connect;
    if (!connect || event.pointerId !== connect.pointer) return undefined;
    const x = event.clientX - connect.left,
      y = event.clientY - connect.top;
    const over = () => {
      const hit = this.#hit(x, y);
      return hit && hit.id !== connect.from ? hit.id : null;
    };
    const report = (phase: DesignConnect["phase"]) => {
      const sample: DesignConnect = { from: connect.from, phase, x, y, over: over() };
      for (const fn of this.#connects.values()) fn(sample);
    };
    if (event.phase === "move") {
      if (!connect.dragged) {
        const dx = x - connect.origin.x,
          dy = y - connect.origin.y;
        if (Math.abs(dx) + Math.abs(dy) < 3) return { type: "prevent-default" };
        connect.dragged = true;
        connect.held = null;
        report("begin");
      }
      report("move");
      return { type: "prevent-default" };
    }
    if (event.phase !== "up" && event.phase !== "cancel") return undefined;
    this.#connect = null;
    this.#capture.releasePointer(connect.pointer);
    if (connect.dragged) {
      report(event.phase === "up" ? "end" : "cancel");
      // A platform that sends the context menu after the release sends it now.
      this.#swallowContext = true;
      queueMicrotask(() => void setTimeout(() => (this.#swallowContext = false), 0));
      return { type: "prevent-default" };
    }
    if (event.phase === "up") {
      if (connect.held) {
        const held = connect.held;
        for (const fn of this.#contexts.values()) fn(held);
      } else if (connect.ctrl) {
        // A Ctrl-click: the selection a click makes.
        const selection = [...this.#selection.get()];
        if (event.modifiers.shift)
          this.#select(
            selection.includes(connect.from)
              ? selection.filter((id) => id !== connect.from)
              : [...selection, connect.from],
          );
        else this.#select([connect.from]);
        this.#paintChrome();
      }
    }
    return { type: "prevent-default" };
  }
  #finish(event: PointerSample, gesture: Gesture, operation: Gesture["operation"]) {
    if (event.phase === "up") {
      const change = gesture.change;
      this.#gesture = null;
      this.#capture.releasePointer(gesture.pointer);
      if (
        change &&
        operation.kind !== "marquee" &&
        (gesture.dragged || operation.kind === "create")
      ) {
        // A drop into a slot's frame is a drop into its container's slot.
        let out: DesignChange = change;
        if (change.type !== "resize" && typeof change.parent === "string") {
          const into = this.#frameOwner(change.parent);
          if (into) out = { ...change, parent: into.id, slot: into.slot };
        }
        if (out.type === "move") Object.freeze(out.ids);
        Object.freeze(out);
        for (const fn of this.#change.values()) fn(out);
      }
      this.w(this.#size.width).h(this.#size.height);
      this.#realize();
      for (const fn of this.#gestures.values()) fn("end");
    }
    return { type: "prevent-default" } as const;
  }
}

type DesignModes = { width: SizingMode; height: SizingMode };

function axisSizing(mode: SizingMode, size: number): AxisSizing {
  // A Fill child may shrink below its content's natural size, as the
  // control itself does on a running form: the wrapper must not hold the
  // row open at its content's width (a nowrap, ellipsized Text's).
  return mode === "fill"
    ? Sizing.fill({ min: 0 })
    : mode === "hug"
      ? Sizing.hug()
      : Sizing.fixed(size);
}

/** Figma's size readout: "120 × Hug", centred under a lone selected item.
 *  A selected container's children get a compact one — "Hug" when both
 *  axes say it, "Fill × Hug" otherwise, a dash for a Fixed axis — tucked in
 *  their bottom-right corner so it covers as little as it can. */
function sizeBadge(rect: DesignRect, modes: DesignModes, child: boolean): Text {
  const part = (mode: SizingMode, size: number) =>
    mode === "fixed" ? (child ? "–" : String(Math.round(size))) : MODE_LABEL[mode];
  const text =
    child && modes.width === modes.height
      ? MODE_LABEL[modes.width]
      : `${part(modes.width, rect.width)} × ${part(modes.height, rect.height)}`;
  const width = text.length * (child ? 5 : 7) + (child ? 6 : 10);
  const height = child ? 11 : 16;
  return new Text(text)
    .absolute()
    .left(
      child
        ? Math.round(rect.x + rect.width - width - 1)
        : Math.round(rect.x + rect.width / 2 - width / 2),
    )
    .top(child ? rect.y + rect.height - height - 1 : rect.y + rect.height + 6)
    .w(width)
    .h(height)
    .boxBorder()
    .textAlign("center")
    .size(child ? 10 : 12)
    .lineHeight(`${String(height)}px`)
    .nowrap()
    .rounded(child ? 2 : 3)
    .background(accentColor(child ? 0.8 : 1))
    .foreground(windowColor())
    .noPointer();
}
