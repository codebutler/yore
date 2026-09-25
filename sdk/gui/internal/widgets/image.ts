// Retained Image widget (#950).

import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Widget } from "./widget.ts";

export class Image extends Widget {
  constructor(source?: string, alt = "") {
    super("image");
    this.content({ imageAlt: alt });
    if (source !== undefined) this.source(source);
  }

  source(value: string | null): this {
    return this.content({ imageSource: value ?? undefined });
  }

  alt(value: string): this {
    return this.content({ imageAlt: value });
  }

  fit(value: "contain" | "cover" | "fill"): this {
    return this.content({ imageFit: value });
  }

  bindFit(value: ReadSignal<"contain" | "cover" | "fill">): this {
    return this.own(effect(() => this.fit(value.get())));
  }

  bindSource(value: ReadSignal<string | null>): this {
    return this.own(effect(() => this.source(value.get())));
  }

  onLoad(handler: () => void): this {
    return this.onImageLoadEvent(() => handler());
  }

  onError(handler: () => void): this {
    return this.onImageErrorEvent(() => handler());
  }
}
