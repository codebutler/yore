// Retained anchored popover widget (#950).

import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import {
  Z_BANDS,
  computePlacement,
  type Bounds,
  type Placement,
  type ZBand,
} from "../floating-layer.ts";
import { Widget } from "./widget.ts";

/** What a popover shows and where it hangs. */
export interface PopoverOptions {
  /** The rectangle it hangs from, in screen pixels. */
  readonly anchor: Bounds;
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
 * import "gui/toolkit" for Popover, Label
 * var tip = Popover.new({
 *   "anchor": {"left": 100, "top": 100, "right": 160, "bottom": 120},
 *   "content": Label.new("Saved")
 * })
 * tip.onDismiss {|e| System.print("gone") }
 * ```
 */
export class Popover extends Widget {
  readonly #options: PopoverOptions;
  #closed = false;
  #unmountOverlay: (() => void) | null = null;
  readonly #dismiss: (() => void)[] = [];

  /** A popover showing `options.content`, hung from `options.anchor`. */
  constructor(options: PopoverOptions) {
    super("popover");
    this.#options = options;
    this.fixed()
      .z(Z_BANDS[options.band ?? "modal"])
      .opacity(0)
      .inert()
      .transformOrigin("left", options.placement === "top-start" ? "bottom" : "top")
      .child(options.content)
      .interactions({ outsidePress: true })
      .onOutsidePressEvent((event) => {
        if (options.trigger && event.targetWidgets.includes(options.trigger.id)) {
          return;
        }
        this.close();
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

  /** The popover closed: Escape, a press outside it, or `close()`. */
  onDismiss(handler: () => void): this {
    this.#dismiss.push(handler);
    return this;
  }

  /** Closes the popover. */
  close(): void {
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
      this.motion(["opacity", "transform"], 100, "ease").opacity(0).scale(0.94);
      this.own(environment.services.scheduler.delay(100, finalize));
    }
    for (const handler of this.#dismiss) handler();
  }

  #place(): void {
    const { anchor } = this.#options;
    if (this.#options.matchWidth) this.minW(anchor.right - anchor.left);
    this.flush();
    const size = this.measure();
    const placed = computePlacement(
      anchor,
      size.width,
      size.height,
      this.#options.placement ?? "bottom-start",
      this.requireEnvironment().services.geometry.read(),
    );
    this.left(placed.left).top(placed.top).inert(false);
    if (this.requireEnvironment().services.preferences.read().reducedMotion) {
      this.scale(1).opacity(1);
      return;
    }
    this.motion(["opacity", "transform"], 100, "ease").scale(0.94).flush();
    this.measure();
    this.scale(1).opacity(1);
  }

  #wireEscape(): void {
    let unregister: (() => void) | null = null;
    let cancelled = false;
    if (!cancelled && !this.#closed) {
      unregister = this.requireEnvironment().services.keyboard.push("popover", (event) => {
        if (event.kind !== "down" || event.key !== "Escape") return;
        this.close();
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
 * import { Label, openPopover } from "../../sdk/gui/toolkit.ts";
 * import { environmentOf } from "../../sdk/gui/environment.ts";
 * const anchor = new Label("Here");
 * openPopover(
 *   { anchor: anchor.measure(), content: new Label("Saved") },
 *   environmentOf(anchor),
 * ).onDismiss(() => console.log("gone"));
 * ```
 */
export function openPopover(options: PopoverOptions, environment: UiEnvironment): Popover {
  return new Popover(options).openOverlay(environment);
}
