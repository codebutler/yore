// Retained VideoPlayer widget (#950).

import { RMediaPlayer } from "./media-player.ts";

export class RVideoPlayer extends RMediaPlayer {
  constructor() {
    super("video");
    this.fill().content({ mediaFit: "contain", mediaPixelated: true });
  }

  fit(value: "contain" | "cover" | "fill"): this {
    return this.content({ mediaFit: value });
  }

  override pixelated(value = true): this {
    return this.content({ mediaPixelated: value });
  }
}
