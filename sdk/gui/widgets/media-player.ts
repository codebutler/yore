// Retained MediaPlayer widget (#950).

import { effect, type ReadSignal } from "../reactive.ts";
import { RWidget } from "./widget.ts";

export class RMediaPlayer extends RWidget {
  constructor(readonly mediaType: "audio" | "video") {
    super("media-player");
    this.content({ mediaType, mediaControls: true });
  }

  source(value: string | null): this {
    return this.content({ mediaSource: value ?? undefined });
  }

  bindSource(value: ReadSignal<string | null>): this {
    return this.own(effect(() => this.source(value.get())));
  }

  controls(value = true): this {
    return this.content({ mediaControls: value });
  }
}
