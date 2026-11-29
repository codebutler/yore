// Audio players on the Skia renderer. An AudioPlayer has no picture, so the
// renderer needs only a transport: each media-player node of `mediaType`
// "audio" is backed by the host's audio media (`SkiaTarget.audioMedia`:
// `createAudioMedia`, bound by both hosts), and reports the same events the
// DOM's media element does. A target without one plays nothing and says so.
// Video and camera players are refused at admission.

import type { AudioMedia, Dispose } from "../media-contract.ts";
import type { MediaPlayerAction } from "./media-player-contract.ts";
import type { ContentState, WidgetEvent, WidgetId } from "./types.ts";

type MediaEvent = Extract<
  WidgetEvent,
  { type: "media-loaded" | "media-time" | "media-playing" | "media-play-result" }
>;

interface Player {
  readonly media: AudioMedia;
  readonly offs: Dispose[];
  source: string | null;
  playing: boolean;
}

const finite = (value: number): number => (Number.isFinite(value) ? value : 0);
const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export class SkiaMediaPlayers {
  readonly #players = new Map<WidgetId, Player>();
  readonly #create: () => AudioMedia;
  readonly #emit: (event: MediaEvent) => void;

  constructor(create: () => AudioMedia, emit: (event: MediaEvent) => void) {
    this.#create = create;
    this.#emit = emit;
  }

  ids(): IterableIterator<WidgetId> {
    return this.#players.keys();
  }

  /** Brings a node's player up to its content: source, gain and speed. */
  sync(id: WidgetId, content: ContentState): void {
    let player = this.#players.get(id);
    if (!player) {
      const media = this.#create();
      const created: Player = { media, offs: [], source: null, playing: false };
      const time = () => {
        this.#emit({
          type: "media-time",
          id,
          currentTime: finite(media.currentTime),
          duration: finite(media.duration),
        });
      };
      created.offs.push(
        media.onLoadedMetadata(() => {
          this.#emit({ type: "media-loaded", id });
          time();
        }),
        media.onTimeUpdate(time),
        media.onEnded(() => {
          this.#playing(id, created, false);
        }),
        media.onError((error) => {
          console.error("[skia-media] audio failed:", error);
          this.#playing(id, created, false);
        }),
      );
      this.#players.set(id, created);
      player = created;
    }
    const source = content.mediaSource ?? null;
    if (source !== player.source) {
      player.source = source;
      this.#playing(id, player, false);
      player.media.source(source);
      this.#emit({ type: "media-time", id, currentTime: 0, duration: 0 });
    }
    player.media.volume = content.mediaMuted ? 0 : (content.mediaVolume ?? 1);
    player.media.playbackRate = content.mediaPlaybackRate ?? 1;
  }

  command(id: WidgetId, action: MediaPlayerAction): void {
    const player = this.#players.get(id);
    if (!player) throw new Error("media-player command requires a realized player");
    const { media } = player;
    if (action.type === "play") {
      const { requestId } = action;
      void media.play().then(
        () => {
          this.#playing(id, player, true);
          this.#emit({ type: "media-play-result", id, requestId, error: null });
        },
        (error: unknown) => {
          this.#emit({ type: "media-play-result", id, requestId, error: message(error) });
        },
      );
    } else if (action.type === "pause") {
      media.pause();
      this.#playing(id, player, false);
    } else {
      media.seek(Math.max(0, action.seconds));
      this.#emit({
        type: "media-time",
        id,
        currentTime: finite(media.currentTime),
        duration: finite(media.duration),
      });
    }
  }

  forget(id: WidgetId): void {
    const player = this.#players.get(id);
    if (!player) return;
    this.#players.delete(id);
    for (const off of player.offs) off();
    void player.media.dispose().catch((error: unknown) => {
      console.error("[skia-media] audio retirement failed:", error);
    });
  }

  dispose(): void {
    for (const id of this.#players.keys()) this.forget(id);
  }

  #playing(id: WidgetId, player: Player, playing: boolean): void {
    if (player.playing === playing || this.#players.get(id) !== player) return;
    player.playing = playing;
    this.#emit({ type: "media-playing", id, playing });
  }
}
