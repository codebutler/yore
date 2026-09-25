// Renderer-owned full-viewport overlay (#950).

import { Surface, type SurfaceOptions } from "./surface.ts";
import type { PressSample } from "./widget.ts";
import type { UiEnvironment } from "../../../platform/ui-environment.ts";

export interface OverlayOptions extends SurfaceOptions {
  /** Close when Escape reaches this overlay's keyboard-broker slot. */
  readonly dismissOnEscape?: boolean;
  /** Called when a configured dismissal trigger fires. */
  readonly onDismiss?: () => void;
}

export class Overlay extends Surface {
  readonly #options: OverlayOptions;
  #unregisterEscape: (() => void) | null = null;
  #escapeCancelled = false;

  constructor(options: OverlayOptions = {}) {
    super(options);
    this.#options = options;
    this.fixed().inset(0);
    this.onClick((event) => this.#backdropPress(event));
  }

  /** Paint a theme-aware dimming backdrop without exposing CSS or a native
   * element to the caller. */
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

  /** Install a value-only callback for presses on the backdrop itself.
   * Presses in child panel content continue to bubble normally, but are not
   * reported as backdrop presses. */
  onBackdropPress(handler: (event: PressSample) => void): this {
    return this.onClick((event) => {
      if (event.id === this.id) handler(event);
    });
  }

  override open(environment: UiEnvironment): this {
    super.open(environment);
    if (this.#options.dismissOnEscape) this.#wireEscape();
    return this;
  }

  override close(): void {
    this.#escapeCancelled = true;
    this.#unregisterEscape?.();
    this.#unregisterEscape = null;
    super.close();
  }

  #backdropPress(event: PressSample): void {
    if (event.id === this.id) this.#options.onDismiss?.();
  }

  #wireEscape(): void {
    let cancelled = false;
    if (!cancelled && !this.#escapeCancelled && this.lifecycle === "mounted") {
      this.#unregisterEscape = this.requireEnvironment().services.keyboard.push(
        "overlay",
        (event) => {
          if (event.kind !== "down" || event.key !== "Escape") return;
          this.#options.onDismiss?.();
          return true;
        },
      );
    }
    this.own(() => {
      cancelled = true;
      this.#unregisterEscape?.();
      this.#unregisterEscape = null;
    });
  }
}
