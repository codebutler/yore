// Retained anchored popover widget (#950).

import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import { desktopWorkArea } from "../../../platform/desktop-area.ts";
import {
  EDGE_MARGIN,
  SLIDE_MS,
  Z_BANDS,
  fitFloating,
  floatingArea,
  largestIn,
  slideFrom,
  type Bounds,
  type Placement,
  type Viewport,
  type ZBand,
  boundsRect,
} from "../floating-layer.ts";
import { Widget, px } from "./widget.ts";
import { Listeners } from "../listeners.ts";
import { openedBy } from "../opened-by.ts";

/** What a popover shows and where it hangs. */
export interface PopoverOptions {
  /** The rectangle it hangs from, in screen pixels. */
  readonly anchor: Bounds;
  /** Optional containing pane, in the same screen coordinates as the anchor. */
  readonly boundary?: Bounds;
  /** Whether Escape dismisses this panel. False lets an owning interaction handle it. */
  readonly dismissOnEscape?: boolean;
  /** Whose the keys are while it is open. `popover` (the default): its own,
   *  as a form's or a menu's. `opener`: they go on to the widget that has the
   *  focus, which keeps it and drives the popover: suggestions for what is
   *  typed, a hint. */
  readonly keyboard?: "popover" | "opener";
  /** What it shows. */
  readonly content: Widget;
  /** Which side of the anchor it opens on ("bottom-start" by default). */
  readonly placement?: Placement;
  /** It is at least as wide as the anchor. */
  readonly matchWidth?: boolean;
  /** The layer it floats in ("modal" by default). */
  readonly band?: ZBand;
  /** The widget that opened this popover, when that widget TOGGLES it. An
   *  outside press is delivered on pointer-down and a click on pointer-up, so
   *  without this a second press on the trigger dismisses the popover and the
   *  click that follows immediately reopens it — the popover flickers and
   *  stays up. Naming the trigger lets a press on it fall through to that
   *  trigger's own handler, which is the one that knows it means "close". */
  readonly trigger?: Widget;
}

/**
 * A floating panel hung from a rectangle — a picker, a note, a small form.
 * It closes on Escape and on a press outside it, and reports that with
 * `onDismiss`. Open it with `openOverlay()` (or `openPopover`).
 *
 * @example
 * ```wren
 * import "gui/floating" for Popover
 * import "gui/toolkit" for Text
 * var tip = Popover.new({
 *   "anchor": {"left": 100, "top": 100, "right": 160, "bottom": 120},
 *   "content": Text.new("Saved")
 * })
 * tip.onDismiss {|e| System.print("gone") }
 * ```
 */
export class Popover extends Widget {
  #options: PopoverOptions;
  #closed = false;
  #unmountOverlay: (() => void) | null = null;
  readonly #dismiss = new Listeners<(reason: "escape" | "outside" | "close") => void>();
  // Where it slides in from and back to: toward the anchor it hangs from.
  #from: { x: number; y: number } = { x: 0, y: 0 };
  // Whether the last placement capped it below its natural height.
  #capped = false;

  /** A popover showing `options.content`, hung from `options.anchor`. */
  constructor(options: PopoverOptions) {
    super("popover");
    this.#options = options;
    this.fixed()
      .pointerEvents("auto")
      .z(Z_BANDS[options.band ?? "modal"])
      .opacity(0)
      .inert()
      .child(options.content)
      .interactions({ outsidePress: true, keysWithOpener: options.keyboard === "opener" })
      .onOutsidePressEvent((event) => {
        if (options.trigger && event.targetWidgets.includes(options.trigger.id)) {
          return;
        }
        this.close("outside");
      });
    this.onResize((event) => {
      if (event.id === this.id && !this.#closed && this.#unmountOverlay) this.#place(false);
    });
  }

  /** Opens the popover on the desktop's floating layer (it must not be in a tree). */
  openOverlay(environment: UiEnvironment): this {
    if (this.lifecycle !== "detached" || this.parent) {
      throw new Error("only a detached root popover can open as an overlay");
    }
    const { trigger, band } = this.#options;
    if (trigger) openedBy(this, trigger, Z_BANDS[band ?? "modal"]);
    const mounted = environment.mount(this);
    this.#unmountOverlay = () => {
      mounted.dispose();
    };
    try {
      this.#wireEscape();
      this.#place();
    } catch (error) {
      mounted.dispose();
      this.#unmountOverlay = null;
      throw error;
    }
    return this;
  }

  /** Follow a moving anchor, constrained to a containing pane when supplied. */
  anchor(anchor: Bounds, boundary?: Bounds): this {
    this.#options = { ...this.#options, anchor, boundary };
    if (this.lifecycle === "mounted" && !this.#closed) this.#place(false);
    return this;
  }

  /** The popover closed: Escape, a press outside it, or `close()`. */
  onDismiss(handler: (reason: "escape" | "outside" | "close") => void): this {
    this.#dismiss.add(handler);
    return this;
  }

  /** Closes the popover. */
  close(reason: "escape" | "outside" | "close" = "close"): void {
    if (this.#closed) return;
    this.#closed = true;
    this.inert();
    const finalize = () => {
      const unmount = this.#unmountOverlay;
      this.#unmountOverlay = null;
      if (unmount) unmount();
      else this.dispose();
    };
    const environment = this.environment;
    if (!environment || environment.services.preferences.read().reducedMotion) finalize();
    else {
      // It goes back the way it came: toward its anchor, fading.
      this.motion(["opacity", "transform"], SLIDE_MS, "ease-in")
        .opacity(0)
        .translate(this.#from.x, this.#from.y);
      this.own(environment.services.scheduler.delay(SLIDE_MS, finalize));
    }
    for (const handler of this.#dismiss.values()) handler(reason);
  }

  #place(animate = true): void {
    const { anchor } = this.#options;
    if (this.#options.matchWidth) this.minW(anchor.right - anchor.left);
    this.flush();
    const environment = this.requireEnvironment();
    // The area it may lie in, in its own coordinates (`floatingArea`). A
    // host that names one (a standalone app's popup) has already kept it
    // off the desktop's struts; otherwise the work area does.
    const area = floatingArea(this, environment, anchor);
    const hosted = environment.services.geometry.floatingArea?.(this) != null;
    const workArea = hosted ? null : desktopWorkArea(boundsRect(anchor));
    const pane =
      this.#options.boundary ??
      (workArea && {
        left: workArea.left,
        top: workArea.top,
        right: workArea.left + workArea.width,
        bottom: workArea.top + workArea.height,
      });
    const clampX = (x: number) => Math.max(area.left, Math.min(area.left + area.width, x));
    const clampY = (y: number) => Math.max(area.top, Math.min(area.top + area.height, y));
    const boundary = pane && {
      left: clampX(pane.left),
      top: clampY(pane.top),
      right: clampX(pane.right),
      bottom: clampY(pane.bottom),
    };
    const margin = boundary ? 4 : EDGE_MARGIN;
    const room: Viewport = boundary
      ? {
          width: boundary.right - boundary.left,
          height: boundary.bottom - boundary.top,
          ...(area.most ? { most: area.most } : {}),
        }
      : area;
    const largest = largestIn(room, margin);
    const roomH = Math.max(1, largest.height);
    this.maxW(Math.max(1, largest.width)).scrollY();
    // A cap from the last placement stays while this one measures (lifting
    // it would lay the popover out at full height in between).
    if (!this.#capped) this.maxH(roomH);
    const outer = this.measure();
    // Once capped, its natural height is its content's: the content keeps
    // its size inside the popover's scroller, so the cap from an earlier
    // placement does not hide how tall it wants to be (and a re-placement on
    // resize lands where the last one did).
    const natural = this.#capped
      ? Math.max(outer.height, this.#options.content.measure().height)
      : outer.height;
    const corner = boundary ?? area;
    const placed = fitFloating(
      {
        left: anchor.left - corner.left,
        right: anchor.right - corner.left,
        top: anchor.top - corner.top,
        bottom: anchor.bottom - corner.top,
      },
      outer.width,
      natural,
      this.#options.placement ?? "bottom-start",
      room,
      margin,
    );
    // Taller than the room on the side it opens: capped there, it scrolls,
    // rather than covering its anchor.
    this.#capped = placed.maxHeight != null;
    this.maxH(placed.maxHeight != null ? Math.max(1, Math.min(roomH, placed.maxHeight)) : roomH);
    const size = {
      width: outer.width,
      height: Math.min(natural, placed.maxHeight ?? roomH, roomH),
    };
    const left = placed.left + corner.left;
    const top = placed.top + corner.top;
    this.left(left).top(top).inert(false);
    // Toward its anchor, on the side it landed (after any flip); centred, it
    // only fades.
    this.#from =
      this.#options.placement === "center"
        ? { x: 0, y: 0 }
        : slideFrom(anchor, {
            left,
            top,
            right: left + size.width,
            bottom: top + size.height,
          });
    // Only the first placement shows it: a later one (a resize, a moving
    // anchor) must not cut short the slide in flight.
    if (!animate) return;
    this.opacity(1).translate(0, 0);
    // `enter` keeps still under reduced motion.
    this.enter(
      { opacity: 0, translateX: px(this.#from.x), translateY: px(this.#from.y) },
      SLIDE_MS,
    );
  }

  #wireEscape(): void {
    let unregister: (() => void) | null = null;
    if (!this.#closed && this.#options.dismissOnEscape !== false) {
      unregister = this.requireEnvironment().services.keyboard.push("popover", (event) => {
        if (this.#closed || event.kind !== "down" || event.key !== "Escape") return;
        this.close("escape");
        return true;
      });
    }
    this.own(() => {
      unregister?.();
    });
  }
}

/**
 * Opens a popover on the desktop's floating layer.
 *
 * @example
 * ```ts
 * import { Text, openPopover } from "../../sdk/gui/toolkit.ts";
 * import { environmentOf } from "../../sdk/gui/environment.ts";
 * const anchor = new Text("Here");
 * openPopover(
 *   { anchor: anchor.measure(), content: new Text("Saved") },
 *   environmentOf(anchor),
 * ).onDismiss(() => console.log("gone"));
 * ```
 */
export function openPopover(options: PopoverOptions, environment: UiEnvironment): Popover {
  return new Popover(options).openOverlay(environment);
}
