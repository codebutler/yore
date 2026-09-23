// Retained artboard policy. The renderer realizes widgets and pointer capture;
// document geometry belongs to the caller and changes only through proposals.
import { effect, signal, untrack, root, type ReadSignal, type Signal } from "../reactive.ts";
import {
  absoluteRect,
  applyResize,
  clampMove,
  clampSharedDelta,
  dropTarget,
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
} from "../design-surface-geom.ts";
import { perfPhase } from "../../platform/perf-debug.ts";
import { Box } from "./box.ts";
import { Canvas } from "./canvas.ts";
import { SelectionMarquee } from "./selection-marquee.ts";
import {
  Widget,
  accentColor,
  foregroundColor,
  type PointerSample,
  type RightClickSample,
} from "./widget.ts";
import type { CanvasPrimitive } from "../../platform/renderer/types.ts";

export type {
  DesignItem,
  DesignSize,
  DesignRect,
  DesignTool,
  DesignChange,
  DesignHandle,
} from "../design-surface-geom.ts";
export interface DesignContextMenu extends RightClickSample {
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

function handleCursor(
  handle: DesignHandle,
): "ns-resize" | "ew-resize" | "nesw-resize" | "nwse-resize" {
  if (handle === "n" || handle === "s") return "ns-resize";
  if (handle === "e" || handle === "w") return "ew-resize";
  if (handle === "ne" || handle === "sw") return "nesw-resize";
  return "nwse-resize";
}

export class DesignSurface extends Box {
  #size: DesignSize = { width: 640, height: 400 };
  #grid = 1;
  #showGrid = false;
  #snap = true;
  #minimum = 10;
  #items: readonly DesignItem[] = [];
  #selection: Signal<string[]> = signal([]);
  #tool: DesignTool = { kind: "pointer" };
  #retained = new Map<DesignItem, Box>();
  #contents = new Map<Box, Widget>();
  #parents: Map<string, string | null> = new Map();
  #gridView = new Canvas().absolute().left(0).top(0).noPointer();
  #itemsView = new Box().absolute().inset(0);
  #chrome = new Box().absolute().inset(0).z(1).noPointer();
  #capture = new Box().absolute().inset(0).z(2).touchAction("none");
  #overlay: Widget | null = null;
  #gesture: Gesture | null = null;
  #interactPress = false;
  #change: ((change: DesignChange) => void)[] = [];
  #activate: ((id: string | null) => void)[] = [];
  #dismiss: (() => void)[] = [];
  #gestures: ((phase: "begin" | "end") => void)[] = [];
  #contexts: ((sample: DesignContextMenu) => void)[] = [];

  constructor() {
    super();
    this.relative()
      .w(640)
      .h(400)
      .shrink(0)
      .overflow("hidden")
      .tabIndex(0)
      .ariaLabel("Design surface")
      .children([this.#gridView, this.#itemsView, this.#chrome, this.#capture]);
    this.#capture.onPointer((event) => this.#pointer(event));
    this.#capture.onDoubleClick((event) => {
      const rect = this.measure();
      const id = this.#hit(event.x - rect.left, event.y - rect.top)?.id ?? null;
      for (const fn of this.#activate) fn(id);
    });
    this.#capture.onRightClick((sample) => {
      const rect = this.measure();
      const itemId = this.#hit(sample.x - rect.left, sample.y - rect.top)?.id ?? null;
      for (const fn of this.#contexts) fn({ ...sample, itemId });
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
        for (const fn of this.#dismiss) fn();
      }
    });
    this.own(() => this.#cancel());
    this.#paintGrid();
  }

  bindSize(value: ReadSignal<DesignSize>): this {
    return this.own(
      effect(() => {
        const next = value.get();
        if (next.width === this.#size.width && next.height === this.#size.height) return;
        this.#size = { ...next };
        untrack(() => {
          this.w(this.#size.width).h(this.#size.height);
          this.#paintGrid();
          this.#paintChrome();
        });
      }),
    );
  }
  grid(step: number): this {
    this.#grid = Number.isFinite(step) ? Math.max(0, step) : 1;
    this.#paintGrid();
    return this;
  }
  /** Whether gestures snap to the grid step (Alt still bypasses it). Off,
   *  the dots can stay visible while moves and resizes land on any pixel. */
  snap(enabled: boolean): this {
    this.#snap = enabled;
    return this;
  }
  showGrid(show: boolean): this {
    this.#showGrid = show;
    this.#paintGrid();
    return this;
  }
  minItemSize(size: number): this {
    this.#minimum = Math.max(0, size);
    return this;
  }
  bindItems<T extends DesignItem>(
    value: ReadSignal<readonly T[]>,
    content: (item: T) => Widget,
  ): this {
    return this.own(
      effect(() => {
        const items = value.get();
        untrack(() =>
          perfPhase("reconcile", () => {
            this.#items = items;
            if (this.#gesture?.originals.some((item) => !items.some((next) => next.id === item.id)))
              this.#cancel();
            const keep = new Set<DesignItem>(items);
            for (const [item, wrapper] of this.#retained) {
              if (!keep.has(item)) {
                perfPhase("retire", () => wrapper.dispose());
                this.#retained.delete(item);
                this.#contents.delete(wrapper);
              }
            }
            const wrappers = new Map<string, Box>();
            for (const item of items) {
              let wrapper = this.#retained.get(item);
              if (!wrapper) {
                const made = perfPhase("content-factory", () =>
                  root((dispose) => {
                    const widget = content(item);
                    const box = new Box()
                      .absolute()
                      .child(widget)
                      .onPointer((event) => {
                        this.#interactPress = event.phase === "down";
                      })
                      .own(dispose);
                    return { box, widget };
                  }),
                );
                wrapper = made.box;
                this.#retained.set(item, wrapper);
                this.#contents.set(wrapper, made.widget);
              }
              wrappers.set(item.id, wrapper);
            }
            // A child's wrapper sits in its container's wrapper, after the
            // container's own content: it is drawn above it, clipped to it,
            // and moves and hides with it.
            const parents = parentsOf(items);
            this.#parents = parents;
            const home = (item: DesignItem): Box => {
              const up = parents.get(item.id) ?? null;
              return up === null ? this.#itemsView : wrappers.get(up)!;
            };
            // Detach every wrapper that changes container first, so a swap
            // (A into B, B out of A) never builds a momentary cycle.
            for (const item of items) {
              const wrapper = wrappers.get(item.id)!;
              if (wrapper.parent && wrapper.parent !== home(item)) wrapper.parent.remove(wrapper);
            }
            const kids = new Map<string, Box[]>();
            const top: Box[] = [];
            for (const item of items) {
              const up = parents.get(item.id) ?? null;
              if (up === null) top.push(wrappers.get(item.id)!);
              else kids.set(up, [...(kids.get(up) ?? []), wrappers.get(item.id)!]);
            }
            perfPhase("attach", () => {
              this.#itemsView.replaceChildren(top);
              for (const item of items) {
                const wrapper = wrappers.get(item.id)!;
                const inner = kids.get(item.id);
                if (!inner && wrapper.childNodes.length <= 1) continue;
                wrapper.replaceChildren([this.#contents.get(wrapper)!, ...(inner ?? [])]);
              }
            });
            this.#selection.set(
              this.#selection
                .get()
                .filter((id) => items.some((item) => item.id === id && item.selectable !== false)),
            );
            this.#realize();
          }),
        );
      }),
    );
  }
  bindSelection(value: Signal<string[]>): this {
    this.#selection = value;
    return this.own(
      effect(() => {
        value.get();
        untrack(() => this.#paintChrome());
      }),
    );
  }
  bindTool(value: ReadSignal<DesignTool>): this {
    return this.own(
      effect(() => {
        const next = value.get();
        untrack(() => {
          if (
            next.kind !== this.#tool.kind ||
            (next.kind === "interact" &&
              this.#tool.kind === "interact" &&
              next.id !== this.#tool.id)
          )
            this.#cancel();
          this.#tool = { ...next };
          this.#realize();
        });
      }),
    );
  }
  onChange(fn: (change: DesignChange) => void): this {
    this.#change.push(fn);
    return this;
  }
  onActivate(fn: (id: string | null) => void): this {
    this.#activate.push(fn);
    return this;
  }
  onDismiss(fn: () => void): this {
    this.#dismiss.push(fn);
    return this;
  }
  onGesture(fn: (phase: "begin" | "end") => void): this {
    this.#gestures.push(fn);
    return this;
  }
  onContextMenu(fn: (sample: DesignContextMenu) => void): this {
    this.#contexts.push(fn);
    return this;
  }

  /** A layer above the artboard's own chrome and capture layer, filling the
   *  surface — for a designer MODE that takes over the pointer (a tab-order
   *  view numbering the items). While it is set, it receives every press;
   *  the caller maps positions to items itself. `null` removes it (the
   *  widget is disposed). */
  overlay(widget: Widget | null): this {
    if (this.#overlay === widget) return this;
    this.#overlay?.dispose();
    this.#overlay = widget;
    if (widget) this.child(widget.absolute().inset(0).z(3));
    return this;
  }

  #contains(item: DesignItem, x: number, y: number): boolean {
    const rect = this.#absolute(item);
    return x >= rect.x && y >= rect.y && x <= rect.x + rect.width && y <= rect.y + rect.height;
  }
  #hit(x: number, y: number): DesignItem | undefined {
    // Ignore nonselectable content, including full-surface decoration layers.
    // Nested items: the innermost, topmost one under the point.
    return hitItem(this.#items, x, y);
  }
  /** The item's (previewed) rectangle in surface coordinates. */
  #absolute(item: DesignItem): DesignRect {
    if ((this.#parents.get(item.id) ?? null) === null) return this.#preview(item);
    return absoluteRect(this.#items, item.id, (i) => this.#preview(i), this.#parents) ?? item;
  }
  /** A container's frame: its own box, from its top-left; the surface's. */
  #frameOf(id: string | null): DesignRect {
    if (id === null) return this.#bounds();
    const item = this.#items.find((i) => i.id === id);
    return item ? { x: 0, y: 0, width: item.width, height: item.height } : this.#bounds();
  }
  #originOf(id: string | null): { x: number; y: number } {
    if (id === null) return { x: 0, y: 0 };
    const rect = absoluteRect(this.#items, id, (i) => i, this.#parents);
    return rect ? { x: rect.x, y: rect.y } : { x: 0, y: 0 };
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
  #position(wrapper: Box, rect: DesignRect): void {
    wrapper.left(rect.x).top(rect.y).w(rect.width).h(rect.height);
  }
  #realize(): void {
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
    for (const [item, wrapper] of this.#retained) {
      const active = this.#tool.kind === "interact" && this.#tool.id === item.id;
      perfPhase("inert-policy", () =>
        wrapper
          .inert(!active)
          .pointerEvents(active ? "auto" : "none")
          .hidden(item.hidden === true),
      );
      // A container clips what is drawn into it.
      if (item.container) wrapper.overflow("hidden");
      this.#position(wrapper, this.#preview(item));
    }
    this.#paintChrome();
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
    perfPhase("overlay", () => this.#buildChrome());
  }
  #buildChrome(): void {
    while (this.#chrome.childNodes.length) this.#chrome.childNodes[0].dispose();
    if (this.#tool.kind === "interact") return;
    const selected = this.#items.filter(
      (item) => this.#selection.get().includes(item.id) && this.#shown(item),
    );
    const gesture = this.#gesture;
    if (gesture && gesture.target !== undefined && gesture.dragged && gesture.target !== null) {
      // Where a create or move will land when it is not the items' own frame.
      const item = this.#items.find((i) => i.id === gesture.target);
      if (item) {
        const rect = absoluteRect(this.#items, item.id, (i) => i, this.#parents) ?? item;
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
              .bg(accentColor())
              .cursor(handleCursor(handle))
              .noPointer(),
          );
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
  #paintGrid(): void {
    const primitives: CanvasPrimitive[] = [];
    if (this.#showGrid && this.#grid > 0) {
      for (let y = 0; y < this.#size.height; y += Math.max(2, this.#grid))
        for (let x = 0; x < this.#size.width; x += Math.max(2, this.#grid))
          primitives.push({
            type: "rectangle",
            origin: [x, y],
            size: [1, 1],
            fill: foregroundColor(0.25),
          });
    }
    this.#gridView
      .w(this.#size.width)
      .h(this.#size.height)
      .backing(this.#size.width, this.#size.height)
      .scene(primitives)
      .hidden(!this.#showGrid);
  }
  #cancel(): void {
    const gesture = this.#gesture;
    if (!gesture) return;
    this.#gesture = null;
    this.#capture.releasePointer(gesture.pointer);
    if (gesture.operation.kind === "marquee") this.#selection.set(gesture.selection);
    this.w(this.#size.width).h(this.#size.height);
    this.#realize();
    for (const fn of this.#gestures) fn("end");
  }
  #pointer(event: PointerSample) {
    if (this.#tool.kind === "interact") return;
    if (event.phase === "down") {
      if (event.button !== 0 || this.#gesture) return;
      // Take keyboard focus without scrolling: on a surface taller than its
      // scroller (a stack on an Artboard), a focus scroll would move the
      // surface under the pointer between the press and the gesture.
      this.focus(true);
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
            this.#selection.set(
              selection.includes(hit.id)
                ? selection.filter((id) => id !== hit.id)
                : [...selection, hit.id],
            );
          else if (!selection.includes(hit.id)) this.#selection.set([hit.id]);
          if (hit.locked || !this.#selection.get().includes(hit.id)) {
            this.#paintChrome();
            return { type: "prevent-default" } as const;
          }
          operation = { kind: "move" };
        } else {
          if (!event.modifiers.shift) this.#selection.set([]);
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
      const into = operation.kind === "create" ? (dropTarget(this.#items, x, y)?.id ?? null) : null;
      this.#gesture = {
        pointer: event.pointerId,
        origin: { x, y },
        left: bounds.left,
        top: bounds.top,
        originals: (operation.kind === "resize" ? moving : originals).map((item) => ({ ...item })),
        selection: event.modifiers.shift ? selection : [],
        dragged: false,
        shift: { x: 0, y: 0 },
        target: into,
        frame: this.#originOf(into),
        operation,
      };
      this.#capture.capturePointer(event.pointerId);
      for (const fn of this.#gestures) fn("begin");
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
      // Items that share a container may leave it: the innermost container
      // under the pointer that is not moving becomes their parent, and the
      // proposal is in its frame. A selection across containers keeps each
      // item in its own parent, and the delta is one each of those frames allows.
      const from = this.#parents.get(anchor.id) ?? null;
      const shared = gesture.originals.every(
        (item) => (this.#parents.get(item.id) ?? null) === from,
      );
      if (!shared) {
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
        gesture.shift = { x: 0, y: 0 };
        gesture.target = null;
        gesture.change = {
          type: "move",
          ids: gesture.originals.map((item) => item.id),
          dx: clamped.dx,
          dy: clamped.dy,
        };
      } else {
        const over =
          dropTarget(
            this.#items,
            gesture.origin.x + dx,
            gesture.origin.y + dy,
            new Set(gesture.originals.map((item) => item.id)),
          )?.id ?? null;
        const old = this.#originOf(from);
        const next = this.#originOf(over);
        const shift = { x: next.x - old.x, y: next.y - old.y };
        const framed = gesture.originals.map((item) => ({
          ...item,
          x: item.x - shift.x,
          y: item.y - shift.y,
        }));
        const start = framed[0]!;
        const moved = clampMove(
          framed,
          dx || over !== from ? snap(start.x + dx, grid) - start.x : 0,
          dy || over !== from ? snap(start.y + dy, grid) - start.y : 0,
          this.#frameOf(over),
        );
        gesture.shift = { x: -shift.x, y: -shift.y };
        gesture.target = over !== from ? over : null;
        gesture.change = {
          type: "move",
          ids: gesture.originals.map((item) => item.id),
          dx: moved[0].x - anchor.x,
          dy: moved[0].y - anchor.y,
          ...(over !== from ? { parent: over } : {}),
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
      if (operation.kind === "marquee")
        this.#selection.set([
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
    if (event.phase === "up") {
      const change = gesture.change;
      this.#gesture = null;
      this.#capture.releasePointer(gesture.pointer);
      if (
        change &&
        operation.kind !== "marquee" &&
        (gesture.dragged || operation.kind === "create")
      ) {
        if (change.type === "move") Object.freeze(change.ids);
        Object.freeze(change);
        for (const fn of this.#change) fn(change);
      }
      this.w(this.#size.width).h(this.#size.height);
      this.#realize();
      for (const fn of this.#gestures) fn("end");
    }
    return { type: "prevent-default" } as const;
  }
}
