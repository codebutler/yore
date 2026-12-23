// Private host seam. Native hosts must bind a decoder + image realization or
// refuse admission; this module never reaches for a browser fallback.
import type { SkiaImage } from "./skia-api.ts";
import type { ContentState, WidgetId, WidgetEvent } from "./types.ts";
import type { MediaPlayerAction } from "./media-player-contract.ts";
export type VideoPlayerEvent = Extract<
  WidgetEvent,
  { type: "media-loaded" | "media-time" | "media-playing" | "media-play-result" }
>;
export interface SkiaVideoSurface {
  sync(content: ContentState): void;
  command(action: MediaPlayerAction): void;
  image(): SkiaImage | null;
  /** Called after a desktop frame actually presented this surface, with the
   *  size of its box in pixels of the screen. */
  presented(width: number, height: number): void;
  dispose(): void;
}
export type SkiaVideoFactory = (
  id: WidgetId,
  emit: (event: VideoPlayerEvent) => void,
  commit: () => void,
) => SkiaVideoSurface;
export interface SkiaVideoProvider {
  /** Pure host readiness, checked before mount/insert changes scene ownership. */
  available(): boolean;
  readonly create: SkiaVideoFactory;
}

interface Owner {
  events(event: VideoPlayerEvent): void;
  invalidate(): void;
}
interface Entry {
  owner: Owner | null;
  surface: SkiaVideoSurface;
}
/** A decoder survives shared fullscreen's cross-root adoption, just as a DOM
 * peer does. Unadopted releases retire at the next microtask. */
export class SkiaVideos {
  readonly #entries = new Map<WidgetId, Entry>();
  sync(owner: Owner, id: WidgetId, content: ContentState, create?: SkiaVideoFactory): void {
    let entry = this.#entries.get(id);
    if (!entry) {
      if (!create) throw new Error("This Skia host has no video media (SkiaTarget.videoMedia)");
      const surface = create(
        id,
        (event) => this.#entries.get(id)?.owner?.events(event),
        () => this.#entries.get(id)?.owner?.invalidate(),
      );
      entry = { owner, surface };
      this.#entries.set(id, entry);
    }
    entry.owner = owner;
    entry.surface.sync(content);
  }
  get(owner: Owner, id: WidgetId): SkiaVideoSurface | undefined {
    const entry = this.#entries.get(id);
    return entry?.owner === owner ? entry.surface : undefined;
  }
  release(owner: Owner, live: ReadonlySet<WidgetId>): void {
    for (const [id, entry] of this.#entries) {
      if (entry.owner !== owner || live.has(id)) continue;
      entry.owner = null;
      queueMicrotask(() => {
        if (entry.owner || this.#entries.get(id) !== entry) return;
        this.#entries.delete(id);
        entry.surface.dispose();
      });
    }
  }
}
