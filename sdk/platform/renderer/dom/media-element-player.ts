// One browser media realization for DOM and browser Skia. Native media events
// execute playback; the shared widgets own controls and fullscreen policy.
import type { ContentState, WidgetEvent, WidgetId } from "../types.ts";
import type { MediaPlayerAction } from "../media-player-contract.ts";

export type MediaPlayerEvent = Extract<
  WidgetEvent,
  { type: "media-loaded" | "media-time" | "media-playing" | "media-play-result" }
>;
const players = new WeakMap<HTMLMediaElement, MediaElementPlayer>();
export function mediaElementPlayer(element: HTMLMediaElement): MediaElementPlayer {
  let player = players.get(element);
  if (!player) {
    player = new MediaElementPlayer(element);
    players.set(element, player);
  }
  return player;
}
export class MediaElementPlayer {
  #emit: ((event: MediaPlayerEvent) => void) | null = null;
  #id!: WidgetId;
  #generation = 0;
  #disposed = false;
  readonly #listeners: Array<[string, () => void]> = [];
  constructor(readonly element: HTMLMediaElement) {}
  bind(id: WidgetId, emit: (event: MediaPlayerEvent) => void): void {
    this.#id = id;
    this.#emit = emit;
    if (this.#listeners.length) return;
    const on = (name: string, fn: () => void) => {
      this.element.addEventListener(name, fn);
      this.#listeners.push([name, fn]);
    };
    on("loadedmetadata", () => {
      this.#emit?.({ type: "media-loaded", id: this.#id });
      this.time();
    });
    for (const name of ["timeupdate", "durationchange", "emptied"])
      on(name, () => {
        this.time();
      });
    on("play", () => this.#emit?.({ type: "media-playing", id: this.#id, playing: true }));
    for (const name of ["pause", "ended", "error"])
      on(name, () => this.#emit?.({ type: "media-playing", id: this.#id, playing: false }));
  }
  sync(changes: ContentState): void {
    const media = this.element;
    if ("mediaSource" in changes && media.getAttribute("src") !== (changes.mediaSource ?? null)) {
      this.#generation++;
      media.pause();
      if (changes.mediaSource === undefined) {
        media.removeAttribute("src");
        media.load();
      } else media.src = changes.mediaSource;
    }
    if ("mediaVolume" in changes) media.volume = changes.mediaVolume ?? 1;
    if ("mediaPlaybackRate" in changes) media.playbackRate = changes.mediaPlaybackRate ?? 1;
    if ("mediaMuted" in changes) media.muted = changes.mediaMuted ?? false;
  }
  time(): void {
    const finite = (n: number) => (Number.isFinite(n) ? n : 0);
    this.#emit?.({
      type: "media-time",
      id: this.#id,
      currentTime: finite(this.element.currentTime),
      duration: finite(this.element.duration),
    });
  }
  command(action: MediaPlayerAction): void {
    if (this.#disposed) throw new Error("Media player disposed");
    const media = this.element;
    if (action.type === "play") {
      const generation = this.#generation;
      const result = (error: string | null) => {
        if (!this.#disposed)
          this.#emit?.({
            type: "media-play-result",
            id: this.#id,
            requestId: action.requestId,
            error: generation === this.#generation ? error : "Playback cancelled",
          });
      };
      void media.play().then(
        () => {
          result(null);
        },
        (error: unknown) => {
          result(error instanceof Error ? error.message : String(error));
        },
      );
    } else if (action.type === "pause") {
      this.#generation++;
      media.pause();
    } else {
      if (!Number.isFinite(action.seconds)) throw new RangeError("Invalid seek time");
      media.currentTime = Math.max(0, action.seconds);
      this.time();
    }
  }
  dispose(): void {
    this.#disposed = true;
    this.#emit = null;
    for (const [name, fn] of this.#listeners) this.element.removeEventListener(name, fn);
    this.#listeners.length = 0;
    this.element.pause();
    this.element.removeAttribute("src");
    this.element.load();
    players.delete(this.element);
  }
}
