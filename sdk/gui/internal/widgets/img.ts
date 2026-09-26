// Retained source-compatible Img widget (#950).

import type { ReadSignal } from "../../../std/signal.ts";
import { Image } from "./image.ts";

/** The legacy Img authoring contract backed entirely by retained image state. */
export class Img extends Image {
  constructor() {
    super();
    this.content({ imageLoading: "lazy" }).fill().pixelated().fit("contain");
  }

  src(value: string | null): this {
    return this.source(value);
  }

  bindSrc(value: ReadSignal<string | null>): this {
    return this.bindSource(value);
  }

  override objectFit(value: "contain" | "cover" | "fill"): this {
    return this.fit(value);
  }
}
