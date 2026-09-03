// Renderer-owned body surface (#950).
//
// Surface is the semantic root for content that must escape an application
// window's stacking context. It deliberately exposes no host element or
// shadow root: the DOM renderer owns body mounting, isolation, and style
// adoption. Overlay adds the common full-viewport backdrop and dismissal
// policy used by screen-level transient UI.

import { mountWidgetToDocumentBody } from "../../platform/widget-portal.ts";
import { Widget } from "./widget.ts";

export interface SurfaceOptions {
  /** Isolate children from document CSS in a renderer-owned shadow root. */
  readonly shadow?: boolean;
  /** Stable compatibility marker for a renderer-owned surface role. */
  readonly marker?: "context-menu";
}

export class Surface extends Widget {
  #mounted: (() => void) | null = null;

  constructor(options: SurfaceOptions = {}) {
    super("surface");
    this.content({
      surface: {
        shadow: options.shadow ?? true,
        ...(options.shadow === false ? {} : { styles: "layered-base" as const }),
        ...(options.marker ? { marker: options.marker } : {}),
      },
    });
  }

  /** Mount this detached root into the renderer-owned document-body portal. */
  open(): this {
    if (this.lifecycle !== "detached" || this.parent) {
      throw new Error("only a detached root surface can open");
    }
    this.#mounted = mountWidgetToDocumentBody(this);
    return this;
  }

  /** Resolve after the renderer has adopted all requested surface styles. */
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
