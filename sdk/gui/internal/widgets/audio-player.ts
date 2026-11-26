// Retained AudioPlayer widget (#950).

import { MediaPlayer } from "./media-player.ts";

/**
 * Plays a sound file, with playback controls supplied separately by `MediaControls`.
 *
 * @example
 * ```wren
 * import "gui/content" for AudioPlayer
 * import "system/files" for Files
 * var song = AudioPlayer.new().source(Files.folder("music") + "/tune.mp3")
 * ```
 *
 * @wren-control icon=music size=240x40 min=120x30 event=PlayingChange
 * @wren-category Content
 */
export class AudioPlayer extends MediaPlayer {
  /** A player with nothing loaded. */
  constructor() {
    super("audio");
  }
}
