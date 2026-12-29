// Retained VideoPlayer widget (#950).

import { screenAwakeHost } from "../../../platform/screen-awake.ts";
import { effect } from "../../../std/signal.ts";
import { MediaPlayer } from "./media-player.ts";

/**
 * Plays a video, scaled to fit its box, with playback controls supplied separately by `MediaControls`.
 *
 * @example
 * ```wren
 * import "gui/content" for VideoPlayer
 * import "system/files" for Files
 * var clip = VideoPlayer.new().source(Files.folder("movies") + "/intro.mp4").fit("cover")
 * ```
 *
 * @wren-control icon=video size=320x180 min=80x60 event=PlayingChange
 * @wren-category Content
 */
export class VideoPlayer extends MediaPlayer {
  /** A player with nothing loaded; the picture fits inside its box. */
  constructor() {
    super("video");
    this.fill().content({ mediaFit: "contain", mediaPixelated: true });
    // Whoever watches it does not touch the computer.
    let release: (() => void) | undefined;
    const letGo = () => {
      release?.();
      release = undefined;
    };
    this.own(
      effect(() => {
        if (this.isPlaying()) release ??= screenAwakeHost()?.hold("Playing a video");
        else letGo();
      }),
    );
    this.own(letGo);
  }

  /** How the picture fills the box: all of it inside (`contain`), the box covered (`cover`, cropping), or stretched (`fill`). */
  fit(value: "contain" | "cover" | "fill"): this {
    return this.content({ mediaFit: value });
  }

  /** How the picture fills the box ("contain" where none was set). */
  getFit(): "contain" | "cover" | "fill" {
    return this.state.content.mediaFit ?? "contain";
  }

  /** Scales the picture up without smoothing (for pixel art). */
  override pixelated(value = true): this {
    return this.content({ mediaPixelated: value });
  }

  /** Whether the picture scales up without smoothing (it does unless `pixelated(false)`). */
  isPixelated(): boolean {
    return this.state.content.mediaPixelated ?? true;
  }
}
