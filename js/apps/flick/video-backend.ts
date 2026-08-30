// js/apps/flick/video-backend.ts — HTML5 video playback backend. Wraps a
// <video> element behind the same interface the asciimation backend exposes
// — Flick's transport UI doesn't know which kind it's driving. Constructed
// when an OS-dragged video opens; disposed when the movie changes.
//
// DOM-free (#627 Phase 3 §4): the <video> element and every DOM API it needs
// (autoplay/muted/playsInline, getUserMedia's sibling `srcObject`-free
// playback path, the loadedmetadata/timeupdate/play/pause/ended listeners)
// now live behind sdk/platform/media-host.ts's `MediaHost` — this file only
// ever holds the opaque handle it hands back. Reached from the DOM-free
// view.ts through the toolkit's `.hostEl()` escape hatch, same as the
// asciimation backend (an opaque `Host` handle, no cast needed either side —
// `MediaHost.attach` takes it directly).

import { createMediaHost } from "../../../sdk/platform/media-host.ts";
import type { PlaybackBackend, PlaybackCallbacks } from "./backend-types.ts";
import type { Box } from "../../../sdk/gui/toolkit.ts";

export interface VideoBackendOpts {
  stage: Box;
  callbacks: PlaybackCallbacks;
}

export function createVideoBackend({ stage, callbacks }: VideoBackendOpts): PlaybackBackend {
  // Inline (was .flick-video in the classic app stylesheet — the toolkit
  // window has no app CSS): fill the stage, letterbox with contain.
  const media = createMediaHost({
    // `.hostEl()` fires synchronously during view construction, well before
    // a backend is ever created (on the user's first play action) — same
    // guaranteed-non-null posture as the asciimation backend's `screen`.
    attach: stage.__deprecated_el,
    className: "flick-video",
    layout: "block",
    objectFit: "contain",
    preload: "metadata",
  });

  const offLoaded = media.onLoaded(() => callbacks.onLoaded?.());
  const offTime = media.onTime(() => callbacks.onProgress?.());
  const offPlaying = media.onPlayingChange((p) => callbacks.onPlayingChange?.(p));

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
    offLoaded();
    offTime();
    offPlaying();
    media.teardown();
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
