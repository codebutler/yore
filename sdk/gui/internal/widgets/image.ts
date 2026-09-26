// Retained Image widget (#950).

import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Widget } from "./widget.ts";

/**
 * A picture, from an address (a `/Home/…` path's URL, or a data: URL).
 */
export class Image extends Widget {
  /** Makes an image from an address, with the text that describes it. */
  constructor(source?: string, alt = "") {
    super("image");
    this.content({ imageAlt: alt });
    if (source !== undefined) this.source(source);
  }

  /** Sets the picture's address (null: none). */
  source(value: string | null): this {
    return this.content({ imageSource: value ?? undefined });
  }

  /** The picture's address (null: none). */
  getSource(): string | null {
    return this.state.content.imageSource ?? null;
  }

  /** Sets the text that describes the picture. */
  alt(value: string): this {
    return this.content({ imageAlt: value });
  }

  /**
   * Sets how the picture fills the widget: "contain" (all of it shows), "cover" (it fills, cropped) or "fill" (it stretches).
   */
  fit(value: "contain" | "cover" | "fill"): this {
    return this.content({ imageFit: value });
  }

  /** How the picture fills the widget ("contain" where none was set). */
  getFit(): "contain" | "cover" | "fill" {
    return this.state.content.imageFit ?? "contain";
  }

  /** Follows a signal with how the picture fills the widget. */
  bindFit(value: ReadSignal<"contain" | "cover" | "fill">): this {
    return this.own(effect(() => this.fit(value.get())));
  }

  /** Follows a signal with the picture's address. */
  bindSource(value: ReadSignal<string | null>): this {
    return this.own(effect(() => this.source(value.get())));
  }

  /** The picture finished loading. */
  onLoad(handler: () => void): this {
    return this.onImageLoadEvent(() => handler());
  }

  /** The picture could not be loaded. */
  onError(handler: () => void): this {
    return this.onImageErrorEvent(() => handler());
  }
}
