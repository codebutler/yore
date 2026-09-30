// Renderer-owned body surface (#950).
//
// Surface is the semantic root for content that must escape an application
// window's stacking context. It deliberately exposes no host element or
// shadow root: the DOM renderer owns body mounting, isolation, and style
// adoption. Overlay adds the common full-viewport backdrop and dismissal
// policy used by screen-level transient UI.

import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import { Widget } from "./widget.ts";

export interface SurfaceOptions {
  /** Isolate children from document CSS in a renderer-owned shadow root. */
  readonly shadow?: boolean;
  /** Stable compatibility marker for a renderer-owned surface role. */
  readonly marker?: "context-menu" | "desktop";
}

export class Surface extends Widget {
  #mounted: (() => void) | null = null;

  constructor(options: SurfaceOptions = {}) {
    super("surface");
    this.content({
      surface: {
        shadow: options.shadow ?? true,
        ...(options.marker ? { marker: options.marker } : {}),
      },
    });
  }

  /** Mount this detached surface in its explicit owning environment. */
  open(environment: UiEnvironment): this {
    if (this.lifecycle !== "detached" || this.parent) {
      throw new Error("only a detached root surface can open");
    }
    const mounted = environment.mount(this);
    this.#mounted = () => mounted.dispose();
    return this;
  }

  /** Resolve after the renderer has completed this surface's realization. */
  override whenReady(): Promise<void> {
    return super.whenReady();
  }

  /** Dispose the surface and its body portal. A closed surface is single-use. */
  close(): void {
    this.dispose();
  }

  override dispose(): void {
    const mounted = this.#mounted;
    this.#mounted = null;
    mounted?.();
    super.dispose();
  }
}
