// Retained anchored popover widget (#950).

import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import { desktopWorkArea } from "../../../platform/desktop-area.ts";
import {
  Z_BANDS,
  computePlacement,
  type Bounds,
  type Placement,
  type ZBand,
} from "../floating-layer.ts";
import { Widget, px } from "./widget.ts";

/** How far a popover slides as it opens and closes, and for how long. */
const SLIDE_PX = 8;
const SLIDE_MS = 120;

/** What a popover shows and where it hangs. */
export interface PopoverOptions {
  /** The rectangle it hangs from, in screen pixels. */
  readonly anchor: Bounds;
  /** Optional containing pane, in the same screen coordinates as the anchor. */
  readonly boundary?: Bounds;
  /** Whether Escape dismisses this panel. False lets an owning interaction handle it. */
  readonly dismissOnEscape?: boolean;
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
 * import "gui/toolkit" for Popover, Text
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
  readonly #dismiss: ((reason: "escape" | "outside" | "close") => void)[] = [];
  // Where it slides in from and back to: toward the anchor it hangs from.
  #from: { x: number; y: number } = { x: 0, y: 0 };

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
      .interactions({ outsidePress: true })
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
    const mounted = environment.mount(this);
    this.#unmountOverlay = () => mounted.dispose();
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
    this.#dismiss.push(handler);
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
    for (const handler of this.#dismiss) handler(reason);
  }

  #place(animate = true): void {
    const { anchor } = this.#options;
    if (this.#options.matchWidth) this.minW(anchor.right - anchor.left);
    this.flush();
    const workArea = desktopWorkArea();
    const pane =
      this.#options.boundary ??
      (workArea && {
        left: workArea.left,
        top: workArea.top,
        right: workArea.left + workArea.width,
        bottom: workArea.top + workArea.height,
      });
    const viewport = this.requireEnvironment().services.geometry.read();
    const boundary = pane && {
      left: Math.max(0, Math.min(viewport.width, pane.left)),
      top: Math.max(0, Math.min(viewport.height, pane.top)),
      right: Math.max(0, Math.min(viewport.width, pane.right)),
      bottom: Math.max(0, Math.min(viewport.height, pane.bottom)),
    };
    this.maxW(Math.max(1, boundary ? boundary.right - boundary.left - 8 : viewport.width - 16))
      .maxH(Math.max(1, boundary ? boundary.bottom - boundary.top - 8 : viewport.height - 16))
      .scrollY();
    const size = this.measure();
    const placed = computePlacement(
      boundary
        ? {
            left: anchor.left - boundary.left,
            right: anchor.right - boundary.left,
            top: anchor.top - boundary.top,
            bottom: anchor.bottom - boundary.top,
          }
        : anchor,
      size.width,
      size.height,
      this.#options.placement ?? "bottom-start",
      boundary
        ? { width: boundary.right - boundary.left, height: boundary.bottom - boundary.top }
        : viewport,
      boundary ? 4 : undefined,
    );
    const left = placed.left + (boundary?.left ?? 0);
    const top = placed.top + (boundary?.top ?? 0);
    this.left(left).top(top).inert(false);
    // The side it opened on, after any flip: below its anchor it drops down,
    // above it rises, beside it slides out sideways; centred, it only fades.
    this.#from =
      this.#options.placement === "center"
        ? { x: 0, y: 0 }
        : top >= anchor.bottom - 1
          ? { x: 0, y: -SLIDE_PX }
          : top + size.height <= anchor.top + 1
            ? { x: 0, y: SLIDE_PX }
            : left >= anchor.right - 1
              ? { x: -SLIDE_PX, y: 0 }
              : left + size.width <= anchor.left + 1
                ? { x: SLIDE_PX, y: 0 }
                : { x: 0, y: 0 };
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
    let cancelled = false;
    if (!cancelled && !this.#closed && this.#options.dismissOnEscape !== false) {
      unregister = this.requireEnvironment().services.keyboard.push("popover", (event) => {
        if (this.#closed || event.kind !== "down" || event.key !== "Escape") return;
        this.close("escape");
        return true;
      });
    }
    this.own(() => {
      cancelled = true;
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
