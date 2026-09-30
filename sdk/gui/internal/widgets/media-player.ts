// Retained MediaPlayer widget (#950).

import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Widget } from "./widget.ts";

/**
 * What `AudioPlayer` and `VideoPlayer` share: a source, the transport
 * (play, pause, seek), and the playback clock as events.
 */
export class MediaPlayer extends Widget {
  #requestSequence = 0;
  #currentTime = 0;
  #duration = 0;
  #playing = false;
  readonly #playRequests = new Map<
    number,
    { resolve: () => void; reject: (error: Error) => void }
  >();

  /** A player of one media type; make an `AudioPlayer` or `VideoPlayer`. */
  protected constructor(readonly mediaType: "audio" | "video") {
    super("media-player");
    this.content({ mediaType, mediaControls: true });
    this.onMediaTimeEvent((event) => {
      this.#currentTime = event.currentTime;
      this.#duration = event.duration;
    });
    this.onMediaPlayingEvent((event) => {
      this.#playing = event.playing;
    });
    this.onMediaPlayResultEvent((event) => {
      const request = this.#playRequests.get(event.requestId);
      if (!request) return;
      this.#playRequests.delete(event.requestId);
      if (event.error) request.reject(new Error(event.error));
      else request.resolve();
    });
    this.own(() => {
      for (const request of this.#playRequests.values()) {
        request.reject(new Error("media player disposed"));
      }
      this.#playRequests.clear();
    });
  }

  /** Plays from this address (null: nothing loaded). */
  source(value: string | null): this {
    return this.content({ mediaSource: value ?? undefined });
  }

  /** Follows a signal with the source address. */
  bindSource(value: ReadSignal<string | null>): this {
    return this.own(effect(() => this.source(value.get())));
  }

  /** Shows the player's own controls (play, the seek bar, volume). */
  controls(value = true): this {
    return this.content({ mediaControls: value });
  }

  /** Loads an address (the same as `source`), finishing once it is set. */
  load(url: string): Promise<void> {
    this.source(url);
    return Promise.resolve();
  }

  /** Starts playing; finishes when playback has started, or fails with why it could not (the player is not on screen, the media will not play). */
  play(): Promise<void> {
    if (this.lifecycle !== "mounted") {
      return Promise.reject(new Error("media player is not mounted"));
    }
    const requestId = ++this.#requestSequence;
    return new Promise<void>((resolve, reject) => {
      this.#playRequests.set(requestId, { resolve, reject });
      try {
        const result = this.invokeRenderer({
          type: "media-player",
          id: this.id,
          action: { type: "play", requestId },
        });
        if (result.type === "none") return;
        this.#playRequests.delete(requestId);
        reject(new Error("renderer returned a media-player value"));
      } catch (error) {
        this.#playRequests.delete(requestId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /** Pauses playback. */
  pause(): this {
    if (this.lifecycle !== "mounted") return this;
    const result = this.invokeRenderer({
      type: "media-player",
      id: this.id,
      action: { type: "pause" },
    });
    if (result.type !== "none") throw new Error("renderer returned a media-player value");
    return this;
  }

  /** Moves the playhead to a time, in seconds from the start. */
  seek(seconds: number): this {
    if (this.lifecycle !== "mounted") return this;
    const result = this.invokeRenderer({
      type: "media-player",
      id: this.id,
      action: { type: "seek", seconds: Math.max(0, seconds) },
    });
    if (result.type !== "none") throw new Error("renderer returned a media-player value");
    return this;
  }

  /** Whether it is playing now. */
  isPlaying(): boolean {
    return this.#playing;
  }

  /** The playhead's time, in seconds. */
  currentTime(): number {
    return this.#currentTime;
  }

  /** The media's length in seconds (0 until it is known). */
  duration(): number {
    return this.#duration;
  }

  /**
   * The media loaded and can play.
   *
   * @wren-design
   */
  onLoaded(handler: () => void): this {
    return this.onMediaLoadedEvent(() => handler());
  }

  /**
   * The playhead moved: its time and the media's length, in seconds.
   *
   * @wren-design
   */
  onTime(handler: (currentTime: number, duration: number) => void): this {
    return this.onMediaTimeEvent((event) => handler(event.currentTime, event.duration));
  }

  /**
   * Playback started or stopped.
   *
   * @wren-design
   */
  onPlayingChange(handler: (playing: boolean) => void): this {
    return this.onMediaPlayingEvent((event) => handler(event.playing));
  }
}
