// Renderer-owned body surface (#950).
//
// Surface is the semantic root for content that must escape an application
// window's stacking context. It deliberately exposes no host element or
// shadow root: the DOM renderer owns body mounting, isolation, and style
// adoption. Overlay adds the common full-viewport backdrop and dismissal
// policy used by screen-level transient UI.

import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import { Widget } from "./widget.ts";
import { coverTaskbar } from "../../../platform/desktop-area.ts";
import { Z_LAYERS } from "../../../platform/z-bands.ts";
import { fillScreen } from "../full-screen.ts";

/** How a surface is realized. */
export interface SurfaceOptions {
  /** Seal its content off from the page (true by default). */
  readonly shadow?: boolean;
  /** Stable compatibility marker for a renderer-owned surface role. */
  readonly marker?: "context-menu" | "desktop";
  /**
   * Where it sits. `desktop`: on the desktop, beneath every window, instead
   * of over them. `presentation`: a full-screen presentation (a slide show,
   * full-screen video or visuals), over every window, the taskbar and the
   * vignette, under dialogs and menus. `menu`: with the desktop's menus, over
   * every window and dialog (a guest program's own pop-up menus). Left out, it
   * sits wherever its own `z()` puts it. Placement only: input and isolation
   * are unchanged.
   */
  readonly layer?: "desktop" | "presentation" | "menu";
}

/**
 * A layer over the desktop, above every window — a full-screen canvas, a
 * floating panel. `open()` puts it up; position it with `fixed()` and the
 * edge offsets. A closed surface cannot open again.
 *
 * @example
 * ```wren
 * import "gui/floating" for Surface
 * import "gui/toolkit" for Text
 * var banner = Surface.new().child(Text.new("Saved"))
 * // banner.open() puts it up over every window; banner.close() takes it down.
 * ```
 */
export class Surface extends Widget {
  readonly #fills: boolean;
  #mounted: (() => void) | null = null;

  /** Makes a surface that is not up yet. */
  constructor(options: SurfaceOptions = {}) {
    super("surface");
    this.content({
      surface: {
        shadow: options.shadow ?? true,
        ...(options.marker ? { marker: options.marker } : {}),
        ...(options.layer === "desktop" ? { layer: options.layer } : {}),
      },
    });
    this.#fills = options.layer === "presentation";
    if (this.#fills) this.z(Z_LAYERS.presentation);
    if (options.layer === "menu") this.z(Z_LAYERS.menu);
  }

  /** Puts the surface up on the desktop. */
  open(environment: UiEnvironment): this {
    if (this.lifecycle !== "detached" || this.parent) {
      throw new Error("only a detached root surface can open");
    }
    if (this.#fills) this.own(fillScreen(this));
    const mounted = environment.mount(this);
    const uncover = this.#fills ? coverTaskbar() : null;
    this.#mounted = () => {
      uncover?.();
      mounted.dispose();
    };
    return this;
  }

  /** Settles once the surface is drawn. */
  override whenReady(): Promise<void> {
    return super.whenReady();
  }

  /** Takes the surface down and disposes it. */
  close(): void {
    this.dispose();
  }

  /** Takes the surface down and disposes it (the same as `close`). */
  override dispose(): void {
    const mounted = this.#mounted;
    this.#mounted = null;
    mounted?.();
    super.dispose();
  }
}
