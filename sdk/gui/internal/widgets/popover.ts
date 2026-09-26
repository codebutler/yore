// Retained anchored popover widget (#950).

import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import {
  Z_BANDS,
  computePlacement,
  type Bounds,
  type Placement,
  type ZBand,
} from "../floating-layer.ts";
import type { WidgetId } from "../../widget-kernel.ts";
import { Widget } from "./widget.ts";

export interface PopoverOptions {
  readonly anchor: Bounds;
  readonly content: Widget;
  readonly placement?: Placement;
  readonly matchWidth?: boolean;
  readonly band?: ZBand;
  /** The widget that opened this popover, when that widget TOGGLES it. An
   *  outside press is delivered on pointer-down and a click on pointer-up, so
   *  without this a second press on the trigger dismisses the popover and the
   *  click that follows immediately reopens it — the popover flickers and
   *  stays up. Naming the trigger lets a press on it fall through to that
   *  trigger's own handler, which is the one that knows it means "close". */
  readonly anchorId?: WidgetId;
  readonly onDismiss?: () => void;
}

export interface PopoverHandle {
  close(): void;
}

export class Popover extends Widget {
  readonly #options: PopoverOptions;
  #closed = false;
  #unmountOverlay: (() => void) | null = null;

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
      .onOutsidePress((event) => {
        if (options.anchorId !== undefined && event.targetWidgets.includes(options.anchorId)) {
          return;
        }
        this.close();
      });
  }

  /** Mount and reveal this standalone popover through the renderer boundary. */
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
    this.#options.onDismiss?.();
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

export function openPopover(options: PopoverOptions, environment: UiEnvironment): PopoverHandle {
  const popover = new Popover(options).openOverlay(environment);
  return { close: () => popover.close() };
}
