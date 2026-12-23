// Renderer-owned full-viewport overlay (#950).

import { Surface, type SurfaceOptions } from "./surface.ts";
import type { PressSample } from "./widget.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import { Listeners } from "../listeners.ts";

/** How an overlay behaves. */
export interface OverlayOptions extends SurfaceOptions {
  /** Report `onDismiss` when Escape is pressed while it is up. */
  readonly dismissOnEscape?: boolean;
}

const dismissals = new WeakMap<WidgetNode, () => void>();

/** What a host does to an overlay whose window lost the user (another
 *  program came to the front): as its backdrop pressed. */
export function dismissOverlay(root: WidgetNode): void {
  dismissals.get(root)?.();
}

/**
 * A full-screen layer over the whole desktop (Quick Look, a picture
 * viewer): a dimming backdrop and whatever panel it holds. A press on the
 * backdrop itself, or Escape when `dismissOnEscape` is set, reports
 * `onDismiss`; the program decides whether to close it.
 *
 * @example
 * ```wren
 * import "gui/floating" for Overlay
 * import "gui/toolkit" for Text
 * var shade = Overlay.new({"dismissOnEscape": true}).backdrop(0.2, 0.5).child(Text.new("Hello"))
 * shade.onDismiss {|e| shade.close() }
 * // shade.open() dims the desktop and shows the label.
 * ```
 */
export class Overlay extends Surface {
  readonly #options: OverlayOptions;
  readonly #dismiss = new Listeners<() => void>();
  #unregisterEscape: (() => void) | null = null;
  #escapeCancelled = false;

  /** Makes a hidden overlay; `open()` shows it. */
  constructor(options: OverlayOptions = {}) {
    super(options);
    this.#options = options;
    this.fixed().inset(0);
    dismissals.set(this, () => {
      this.#dismissed();
    });
    this.onClick((event) => {
      this.#backdropPress(event);
    });
  }

  /** Dims the desktop behind it: the backdrop's opacity in light and in dark mode, each 0 to 1. */
  backdrop(light: number, dark: number): this {
    if (![light, dark].every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) {
      throw new Error("overlay backdrop opacity must be between 0 and 1");
    }
    return this.content({
      surface: {
        shadow: this.state.content.surface?.shadow ?? true,
        backdrop: { light, dark },
      },
    });
  }

  /** Runs when the backdrop itself is pressed (a press inside the panel is not one). */
  onBackdropPress(handler: (event: PressSample) => void): this {
    return this.onClick((event) => {
      if (event.id === this.id) handler(event);
    });
  }

  /** Runs when the overlay is dismissed: its backdrop pressed, or Escape with `dismissOnEscape`. */
  onDismiss(handler: () => void): this {
    this.#dismiss.add(handler);
    return this;
  }

  /** Shows the overlay on the desktop. */
  override open(environment: UiEnvironment): this {
    super.open(environment);
    if (this.#options.dismissOnEscape) this.#wireEscape();
    return this;
  }

  /** Takes the overlay off the desktop. */
  override close(): void {
    this.#escapeCancelled = true;
    this.#unregisterEscape?.();
    this.#unregisterEscape = null;
    super.close();
  }

  #backdropPress(event: PressSample): void {
    if (event.id === this.id) this.#dismissed();
  }

  #dismissed(): void {
    for (const handler of this.#dismiss.values()) handler();
  }

  #wireEscape(): void {
    if (!this.#escapeCancelled && this.lifecycle === "mounted") {
      this.#unregisterEscape = this.requireEnvironment().services.keyboard.push(
        "overlay",
        (event) => {
          if (event.kind !== "down" || event.key !== "Escape") return;
          this.#dismissed();
          return true;
        },
      );
    }
    this.own(() => {
      this.#unregisterEscape?.();
      this.#unregisterEscape = null;
    });
  }
}
