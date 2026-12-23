// Retained MediaPlayer widget (#950).

import { effect, signal, untrack, type ReadSignal } from "../../../std/signal.ts";
import { isWebAddress } from "../../../platform/web-address.ts";
import { Widget, widgetDesignMode } from "./widget.ts";

/**
 * What `AudioPlayer` and `VideoPlayer` share: a source, the transport
 * (play, pause, seek), and the playback clock as events.
 */
export class MediaPlayer extends Widget {
  #requestSequence = 0;
  #source = signal<string | null>(null);
  #currentTime = signal(0);
  #duration = signal(0);
  #playing = signal(false);
  #volume = signal(1);
  #playbackRate = signal(1);
  #muted = signal(false);
  readonly #playRequests = new Map<
    number,
    { resolve: () => void; reject: (error: Error) => void }
  >();

  /** A player of one media type; make an `AudioPlayer` or `VideoPlayer`. */
  protected constructor(readonly mediaType: "audio" | "video") {
    super("media-player");
    this.content({ mediaType, mediaVolume: 1, mediaMuted: false, mediaPlaybackRate: 1 });
    this.onMediaTimeEvent((event) => {
      this.#currentTime.set(event.currentTime);
      this.#duration.set(event.duration);
    });
    this.onMediaPlayingEvent((event) => {
      this.#playing.set(event.playing);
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

  // The film fits itself to its room: Fill may be smaller than it is.
  protected override fillsWithoutContentFloor(): boolean {
    return true;
  }

  /**
   * Plays from this address (null: nothing loaded).
   *
   * @wren-design row=formula
   */
  source(value: string | null): this {
    if (untrack(() => this.#source.get()) === value) return this;
    if (this.#playing.get()) this.pause();
    this.#playing.set(false);
    this.#currentTime.set(0);
    this.#duration.set(0);
    this.#source.set(value);
    return this.#load();
  }

  /** A designer loads nothing from the web: the program does when it runs. */
  #load(): this {
    const source = untrack(() => this.#source.get());
    const held = source !== null && widgetDesignMode(this) && isWebAddress(source);
    return this.content({ mediaSource: held ? undefined : (source ?? undefined) });
  }

  protected override designModeChanged(value: boolean): void {
    super.designModeChanged(value);
    this.#load();
  }

  /** Current source address; reactive when read inside an effect. */
  getSource(): string | null {
    return this.#source.get();
  }

  /** Follows a signal with the source address. */
  bindSource(value: ReadSignal<string | null>): this {
    return this.own(effect(() => this.source(value.get())));
  }

  /** Playback volume, from silent (0) to full (1). */
  volume(value: number): this {
    const volume = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1;
    this.#volume.set(volume);
    return this.content({ mediaVolume: volume });
  }

  /** Current volume; reactive when read inside an effect. */
  getVolume(): number {
    return this.#volume.get();
  }

  /** Playback speed, from one quarter to four times normal. */
  playbackRate(value: number): this {
    const rate = Number.isFinite(value) ? Math.max(0.25, Math.min(4, value)) : 1;
    this.#playbackRate.set(rate);
    return this.content({ mediaPlaybackRate: rate });
  }

  /** Current playback speed; reactive when read inside an effect. */
  getPlaybackRate(): number {
    return this.#playbackRate.get();
  }

  /** Silence playback without changing its volume. */
  muted(value: boolean): this {
    this.#muted.set(value);
    return this.content({ mediaMuted: value });
  }

  /** Whether playback is muted; reactive when read inside an effect. */
  isMuted(): boolean {
    return this.#muted.get();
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
    return this.#playing.get();
  }

  /** The playhead's time, in seconds. */
  currentTime(): number {
    return this.#currentTime.get();
  }

  /** The media's length in seconds (0 until it is known). */
  duration(): number {
    return this.#duration.get();
  }

  /**
   * The media loaded and can play.
   *
   * @wren-design
   */
  onLoaded(handler: () => void): this {
    return this.onMediaLoadedEvent(() => {
      handler();
    });
  }

  /**
   * The playhead moved: its time and the media's length, in seconds.
   *
   * @wren-design
   */
  onTime(handler: (currentTime: number, duration: number) => void): this {
    return this.onMediaTimeEvent((event) => {
      handler(event.currentTime, event.duration);
    });
  }

  /**
   * Playback started or stopped.
   *
   * @wren-design
   */
  onPlayingChange(handler: (playing: boolean) => void): this {
    return this.onMediaPlayingEvent((event) => {
      handler(event.playing);
    });
  }
}
