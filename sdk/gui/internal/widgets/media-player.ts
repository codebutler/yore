// Retained MediaPlayer widget (#950).

import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Widget } from "./widget.ts";

export class MediaPlayer extends Widget {
  #requestSequence = 0;
  #currentTime = 0;
  #duration = 0;
  #playing = false;
  readonly #playRequests = new Map<
    number,
    { resolve: () => void; reject: (error: Error) => void }
  >();

  constructor(readonly mediaType: "audio" | "video") {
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

  source(value: string | null): this {
    return this.content({ mediaSource: value ?? undefined });
  }

  bindSource(value: ReadSignal<string | null>): this {
    return this.own(effect(() => this.source(value.get())));
  }

  controls(value = true): this {
    return this.content({ mediaControls: value });
  }

  load(url: string): Promise<void> {
    this.source(url);
    return Promise.resolve();
  }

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

  isPlaying(): boolean {
    return this.#playing;
  }

  currentTime(): number {
    return this.#currentTime;
  }

  duration(): number {
    return this.#duration;
  }

  onLoaded(handler: () => void): this {
    return this.onMediaLoadedEvent(() => handler());
  }

  onTime(handler: (currentTime: number, duration: number) => void): this {
    return this.onMediaTimeEvent((event) => handler(event.currentTime, event.duration));
  }

  onPlayingChange(handler: (playing: boolean) => void): this {
    return this.onMediaPlayingEvent((event) => handler(event.playing));
  }
}
