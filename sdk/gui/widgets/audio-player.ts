// Retained AudioPlayer widget (#950).

import { MediaPlayer } from "./media-player.ts";

export class AudioPlayer extends MediaPlayer {
  constructor() {
    super("audio");
  }
}
