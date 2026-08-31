// js/apps/flick/video-backend.ts — HTML5 video playback backend. Wraps a
// <video> element behind the same interface the asciimation backend exposes
// — Flick's transport UI doesn't know which kind it's driving. Constructed
// when an OS-dragged video opens; disposed when the movie changes.
//
// DOM-free (#950): playback is expressed through the retained VideoPlayer
// capability. Its renderer-private backend owns the native media element,
// events, promises, and teardown; Flick sees only values and commands.

import { RVideoPlayer as VideoPlayer, type RBox as Box } from "../../../sdk/gui/toolkit.ts";
import type { PlaybackBackend, PlaybackCallbacks } from "./backend-types.ts";

export interface VideoBackendOpts {
  stage: Box;
  callbacks: PlaybackCallbacks;
}

export function createVideoBackend({ stage, callbacks }: VideoBackendOpts): PlaybackBackend {
  const media = new VideoPlayer().controls(false).pixelated(false).fit("contain");
  stage.replaceChildren([media]);
  media
    .onLoaded(() => callbacks.onLoaded?.())
    .onTime(() => callbacks.onProgress?.())
    .onPlayingChange((playing) => callbacks.onPlayingChange?.(playing));

  async function load({ url }: { url?: string }): Promise<void> {
    await media.load(url as string);
  }

  async function play(): Promise<void> {
    try {
      await media.play();
    } catch (err) {
      console.warn("[flick] video play failed:", err);
    }
  }

  function pause(): void {
    media.pause();
  }

  // Video seeks in ms — seek bar max is duration in ms.
  function seek(ms: number): void {
    media.seek(ms / 1000);
    callbacks.onProgress?.();
  }

  function isPlaying(): boolean {
    return media.isPlaying();
  }
  function getCurrentMs(): number {
    return media.currentTime() * 1000;
  }
  function getDurationMs(): number {
    return media.duration() * 1000;
  }
  function getSeekMax(): number {
    return getDurationMs();
  }
  function getSeekValue(): number {
    return getCurrentMs();
  }

  function dispose(): void {
    media.dispose();
  }

  return {
    kind: "video",
    load,
    play,
    pause,
    seek,
    isPlaying,
    getCurrentMs,
    getDurationMs,
    getSeekMax,
    getSeekValue,
    dispose,
  };
}
