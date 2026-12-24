// Retained Artboard widget — a fixed-size work surface (a painting, a form) on
// a scrollable, sunken backdrop, with optional right / bottom / corner resize
// handles. Extracted from Brush's canvas frame; Wrench's form designer is the
// next host.
//
// The size is the app's: `bindSize` positions the artboard and its handles,
// and a handle drag reports `{ width, height, phase }` values — preview while
// dragging (a dashed outline shows the proposed size), commit on release,
// cancel if the pointer is lost. The widget never resizes itself; the app
// applies a commit by writing its size signal (and recording its own undo).
//
// The handles stay invisible until the pointer comes near one, like a
// classic paint program's canvas grips, and stay shown while a drag runs.

import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { type DesignItem, type DesignSurface, makeDesignSurface } from "./design-surface.ts";
import { type WindowFramePreview, makeWindowFramePreview } from "./window-frame-preview.ts";
import { type PointerSample, Widget, accentColor, foregroundColor, windowColor } from "./widget.ts";
import { HandlerSlot } from "../listeners.ts";

/** A surface size, in pixels. */
export interface ArtboardSize {
  /** The width, in pixels. */
  readonly width: number;
  /** The height, in pixels. */
  readonly height: number;
}

/** A proposed surface size and where the drag is. */
export interface ArtboardResize extends ArtboardSize {
  /** `preview` while dragging, `commit` on release (possibly the unchanged
   *  size), `cancel` — carrying the size the drag started from — when the
   *  pointer is lost. */
  readonly phase: "preview" | "commit" | "cancel";
}

export type ArtboardEdge = "right" | "bottom" | "corner";

/** Fixed decoration the surface draws around its sized box (a window frame
 *  around a form's client area), in px. */
export interface ArtboardInsets {
  /** The decoration left of the box, in pixels. */
  readonly left: number;
  /** The decoration above the box, in pixels. */
  readonly top: number;
  /** The decoration right of the box, in pixels. */
  readonly right: number;
  /** The decoration below the box, in pixels. */
  readonly bottom: number;
}

const NO_INSETS: ArtboardInsets = { left: 0, top: 0, right: 0, bottom: 0 };

export interface ArtboardResizeOptions {
  /** Which handles to show. Default all three. */
  readonly edges?: readonly ArtboardEdge[];
  /** Smallest size a drag proposes. Default 1×1. */
  readonly min?: ArtboardSize;
  /** Largest size a drag proposes. Default unbounded. */
  readonly max?: ArtboardSize;
  /** Proposed sizes round to this step before clamping (a designer's grid).
   *  Default 1: whole pixels. */
  readonly snap?: number;
}

/** The artboard's default offset inside the backdrop's bevel (Brush's). */
const INSET = 1;
/** A 7px handle plus its 1px border, halved: handles straddle the edge. */
const HANDLE_HALF = 4;
/** Show a handle when the pointer is this close to its centre. */
const HANDLE_NEAR_PX = 28;

const HANDLE_CURSOR = { right: "ew-resize", bottom: "ns-resize", corner: "nwse-resize" } as const;
const HANDLE_TIP = { right: "Resize width", bottom: "Resize height", corner: "Resize" } as const;

interface Handle {
  readonly edge: ArtboardEdge;
  readonly widget: Box;
  /** Handle center offset relative to the stage's top-left corner, px. */
  x: number;
  y: number;
  shown: boolean;
}

interface Drag {
  readonly edge: ArtboardEdge;
  readonly pointerId: number;
  readonly start: ArtboardSize;
  readonly x: number;
  readonly y: number;
  width: number;
  height: number;
}

function axis(value: ArtboardSize | undefined, key: "width" | "height", fallback: number) {
  return value === undefined ? fallback : value[key];
}

/**
 * A fixed-size work surface (a painting, a form) on a scrollable, sunken
 * backdrop, with optional resize handles. The size is the program's: a
 * handle drag reports proposals, and the program applies a commit by
 * setting `surfaceSize`.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Box
 * import "gui/tools" for Artboard
 * var board = Artboard.new().surface(Box.new()).surfaceSize({"width": 320, "height": 200})
 * board.resizable({"snap": 10})
 * board.onSurfaceResize {|e|
 *   if (e.phase == "commit") board.surfaceSize({"width": e.width, "height": e.height})
 * }
 * ```
 *
 * @wren-control icon=clipboard size=320x200 min=60x40 event=SurfaceResize
 * @wren-category Layout
 */
export class Artboard extends Widget {
  readonly #stage: Box;
  readonly #outline: Box;
  readonly #extent: Box;
  readonly #handles: Handle[] = [];
  #size: ArtboardSize = { width: 0, height: 0 };
  #insets: ArtboardInsets = NO_INSETS;
  #margin = INSET;
  #resize: Required<Pick<ArtboardResizeOptions, "snap">> & ArtboardResizeOptions = { snap: 1 };
  #drag: Drag | null = null;
  readonly #onResize = new HandlerSlot<(change: ArtboardResize) => void>();
  /** Cached screen origin of `#stage` across pointer moves; cleared on leave,
   *  scroll, resize, and layout placement so hover avoids per-move `rect()` IPC. */
  #stageOrigin: { readonly left: number; readonly top: number } | null = null;
  /** The surface last given (`surface`, `designSurface`, `windowFrame`). */
  #surface: Widget | null = null;

  /** An empty backdrop; give it a `surface` and a `surfaceSize`. */
  constructor() {
    super("box");
    // Brush's sunken Win95 client area: light top/left, dark bottom/right.
    this.grow()
      .minW(0)
      .minH(0)
      .relative()
      .scroll()
      .borderTop(accentColor(0.55))
      .borderLeft(accentColor(0.55))
      .borderRight(accentColor(0.15))
      .borderBottom(accentColor(0.15))
      .shadow(accentColor(0.25), 1, 1, 0, 0, true)
      .paintBackground(windowColor());

    this.#stage = new Box().absolute().top(INSET).left(INSET);
    this.#outline = new Box()
      .absolute()
      .top(INSET)
      .left(INSET)
      .border(accentColor(), 1, "dashed")
      .boxBorder()
      .pointerEvents("none")
      .z(4)
      .setHidden(true);
    // The scroll extent: an empty box from the backdrop's corner to the
    // surface's far edge plus the margin again, so a surface larger than the
    // backdrop scrolls to the same gap after it as before it — with or
    // without resize handles (absolute children's margins never extend the
    // scrollable area; their boxes do).
    this.#extent = new Box().absolute().top(0).left(0).pointerEvents("none").ariaHidden();
    this.children([this.#stage, this.#outline, this.#extent]);

    this.onScroll(() => {
      this.#stageOrigin = null;
    });
    this.onResize(() => {
      this.#stageOrigin = null;
    });
    this.onPointer((p) => {
      if (this.#drag) return;
      if (p.phase === "leave") {
        this.#stageOrigin = null;
        for (const handle of this.#handles) this.#reveal(handle, false);
      } else if (p.phase === "enter") {
        this.#stageOrigin = null;
      } else if (p.phase === "move") {
        if (!this.#handles.length) return;
        let origin = this.#stageOrigin;
        if (!origin) {
          const r = this.#stage.rect();
          origin = { left: r.left, top: r.top };
          this.#stageOrigin = origin;
        }
        for (const handle of this.#handles) {
          const dx = p.clientX - (origin.left + handle.x);
          const dy = p.clientY - (origin.top + handle.y);
          this.#reveal(handle, dx * dx + dy * dy < HANDLE_NEAR_PX * HANDLE_NEAR_PX);
        }
      }
    });
  }

  /**
   * The fixed-size work surface. Its box is the bound size (plus any
   * `bindSurfaceInsets` decoration); content that positions itself
   * absolutely resolves against it.
   *
   * @wren-slot widget surface Surface
   */
  surface(widget: Widget): this {
    this.#stage.child(widget);
    this.#surface = widget;
    return this;
  }

  /**
   * Makes a designer's surface (an artboard of real widgets the user
   * selects, moves and resizes) and shows it as this artboard's surface.
   *
   * @example
   * ```wren
   * import "gui/tools" for Artboard
   * var board = Artboard.new()
   * var surface = board.designSurface()
   * surface.designItems([{"id": "a", "x": 0, "y": 0, "width": 40, "height": 20}])
   * System.print(surface.getDesignItems().count) //> 1
   * ```
   */
  designSurface<T extends DesignItem = DesignItem>(): DesignSurface<T> {
    const surface = makeDesignSurface<T>();
    this.surface(surface);
    return surface;
  }

  /**
   * Draws an application window's frame around the surface — the chrome
   * real windows wear, as a form designer shows the window a form runs in —
   * and returns the frame to set its look and client size. The artboard
   * makes room for the frame as its look changes; sizes stay the client's.
   *
   * @example
   * ```wren
   * import "gui/tools" for Artboard
   * var board = Artboard.new()
   * board.designSurface()
   * var frame = board.windowFrame().look({"title": "Form1"})
   * System.print(frame.getInsets().top > 0) //> true
   * ```
   */
  windowFrame(): WindowFramePreview {
    const client = this.#surface ?? new Box();
    this.#stage.remove(client);
    const frame = makeWindowFramePreview(client);
    this.surface(frame);
    this.surfaceInsets(frame.getInsets());
    frame.onInsetsChange((insets) => this.surfaceInsets(insets));
    return frame;
  }

  /** The surface's size: its inner box, without a `surfaceInsets` decoration. */
  surfaceSize(size: ArtboardSize): this {
    this.#size = { width: size.width, height: size.height };
    this.#place();
    return this;
  }

  /** The surface's size (`surfaceSize`). */
  getSurfaceSize(): ArtboardSize {
    return this.#size;
  }

  /** Follows a signal with the surface's size. */
  bindSurfaceSize(size: ReadSignal<ArtboardSize>): this {
    return this.own(effect(() => this.surfaceSize(size.get())));
  }

  /** Space between the backdrop's bevel and the surface's top-left corner,
   *  and the scrollable space past its bottom-right corner. Default 1px:
   *  Brush's canvas sits right inside the bevel. */
  surfaceMargin(px: number): this {
    this.#margin = Math.max(0, px);
    this.#stage.top(this.#margin).left(this.#margin);
    this.#outline.top(this.#margin).left(this.#margin);
    this.#place();
    return this;
  }

  /** The space between the backdrop's bevel and the surface (`surfaceMargin`), in pixels. */
  getSurfaceMargin(): number {
    return this.#margin;
  }

  /** A decoration the surface draws around its bound size — a window frame
   *  around a form. The bound size, snapping, limits and reported sizes stay
   *  the inner box's; the artboard makes room for the decoration and puts the
   *  handles and the drag outline on its outer edge. */
  surfaceInsets(insets: ArtboardInsets): this {
    this.#insets = {
      left: insets.left,
      top: insets.top,
      right: insets.right,
      bottom: insets.bottom,
    };
    this.#place();
    return this;
  }

  /** The decoration around the surface's bound size (`surfaceInsets`). */
  getSurfaceInsets(): ArtboardInsets {
    return this.#insets;
  }

  /** Follows a signal with the surface's decoration (`surfaceInsets`). */
  bindSurfaceInsets(insets: ReadSignal<ArtboardInsets>): this {
    return this.own(effect(() => this.surfaceInsets(insets.get())));
  }

  /** The outer box for an inner size. */
  #outer(size: ArtboardSize): ArtboardSize {
    const { left, top, right, bottom } = this.#insets;
    return { width: left + size.width + right, height: top + size.height + bottom };
  }

  /** Shows resize handles (`noResize` removes them). */
  resizable(options: ArtboardResizeOptions = {}): this {
    this.#removeHandles();
    this.#resize = { ...options, snap: Math.max(1, options.snap ?? 1) };
    for (const edge of options.edges ?? (["right", "bottom", "corner"] as const)) {
      const widget = new Box()
        .absolute()
        .w(7)
        .h(7)
        .background(foregroundColor(0.85))
        .border(windowColor())
        .boxContent()
        .z(5)
        .ownsTouch()
        .opacity(0)
        .pointerEvents("none")
        .motion(["opacity"], 80, "linear")
        .cursor(HANDLE_CURSOR[edge])
        .tooltip(HANDLE_TIP[edge]);
      this.#wire(edge, widget);
      this.#handles.push({ edge, widget, x: 0, y: 0, shown: false });
      this.child(widget);
    }
    this.#place();
    return this;
  }

  /** Removes the resize handles (a read-only view, a fixed size). */
  noResize(): this {
    this.#removeHandles();
    return this;
  }

  /** An in-progress drag is cancelled first: disposing the handle
   *  mid-gesture would leave the drag set, and every handle created
   *  afterwards would ignore pointer-down. */
  #removeHandles(): void {
    this.#cancelDrag();
    this.#stageOrigin = null;
    for (const { widget } of this.#handles.splice(0)) widget.dispose();
  }

  /**
   * A handle proposed a size (`preview`), let go (`commit`) or was lost (`cancel`, with the starting size).
   *
   * @wren-design
   */
  onSurfaceResize(handler: (change: ArtboardResize) => void): this {
    this.#onResize.set(handler);
    return this;
  }

  #reveal(handle: Handle, shown: boolean): void {
    if (handle.shown === shown) return;
    handle.shown = shown;
    handle.widget.opacity(shown ? 1 : 0).pointerEvents(shown ? "auto" : "none");
  }

  #place(): void {
    this.#stageOrigin = null;
    const { width: w, height: h } = this.#outer(this.#size);
    this.#stage.w(w).h(h);
    this.#extent.w(this.#margin * 2 + w).h(this.#margin * 2 + h);
    for (const handle of this.#handles) {
      const x = handle.edge === "bottom" ? Math.round(w / 2) : w;
      const y = handle.edge === "right" ? Math.round(h / 2) : h;
      handle.x = x + 0.5;
      handle.y = y + 0.5;
      handle.widget.left(this.#margin + x - HANDLE_HALF).top(this.#margin + y - HANDLE_HALF);
    }
  }

  #propose(value: number, key: "width" | "height"): number {
    const { snap, min, max } = this.#resize;
    const snapped = Math.round(value / snap) * snap;
    return Math.max(axis(min, key, 1), Math.min(axis(max, key, Infinity), snapped));
  }

  /** Drop a gesture whose handle is about to go away. Same report as a lost
   *  pointer: the size the drag started from, phase `cancel`. */
  #cancelDrag(): void {
    const drag = this.#drag;
    if (!drag) return;
    this.#drag = null;
    this.#stageOrigin = null;
    this.#outline.setHidden(true);
    for (const handle of this.#handles) {
      handle.shown = false;
      handle.widget.opacity(0).pointerEvents("none");
    }
    this.#onResize.get()?.({ width: drag.start.width, height: drag.start.height, phase: "cancel" });
  }

  #wire(edge: ArtboardEdge, widget: Box): void {
    const end = (p: PointerSample, phase: "commit" | "cancel"): void => {
      const drag = this.#drag;
      if (!drag || drag.edge !== edge || p.pointerId !== drag.pointerId) return;
      this.#drag = null;
      this.#stageOrigin = null;
      this.#outline.setHidden(true);
      for (const handle of this.#handles) {
        handle.shown = false;
        handle.widget.opacity(0).pointerEvents("none");
      }
      const size = phase === "commit" ? drag : drag.start;
      this.#onResize.get()?.({ width: size.width, height: size.height, phase });
    };
    widget.onPointer((p) => {
      if (p.phase === "down") {
        if (p.button !== 0) return;
        widget.capturePointer(p.pointerId);
        if (this.#drag) return;
        const { width, height } = this.#size;
        this.#drag = {
          edge,
          pointerId: p.pointerId,
          start: { width, height },
          x: p.clientX,
          y: p.clientY,
          width,
          height,
        };
        for (const handle of this.#handles) {
          handle.shown = true;
          handle.widget.opacity(1);
        }
        const outer = this.#outer({ width, height });
        this.#outline.setHidden(false).w(outer.width).h(outer.height);
        return { type: "prevent-default" };
      }
      if (p.phase === "up") {
        end(p, "commit");
        return;
      }
      if (p.phase === "cancel") {
        end(p, "cancel");
        return;
      }
      if (p.phase === "move") {
        const drag = this.#drag;
        if (!drag || drag.edge !== edge || p.pointerId !== drag.pointerId) return;
        const width =
          edge === "bottom"
            ? drag.width
            : this.#propose(drag.start.width + p.clientX - drag.x, "width");
        const height =
          edge === "right"
            ? drag.height
            : this.#propose(drag.start.height + p.clientY - drag.y, "height");
        if (width === drag.width && height === drag.height) return;
        drag.width = width;
        drag.height = height;
        const outer = this.#outer({ width, height });
        this.#outline.w(outer.width).h(outer.height);
        this.#onResize.get()?.({ width, height, phase: "preview" });
      }
      return undefined;
    });
  }
}
