// js/apps/flick/video-backend.ts — HTML5 video playback backend. Wraps a
// <video> element behind the same interface the asciimation backend exposes
// — Flick's transport UI doesn't know which kind it's driving. Constructed
// when an OS-dragged video opens; disposed when the movie changes.
//
// DOM-typed driver (real `dom` lib via tsconfig.drivers.json, zero `any`):
// reached from the DOM-free view.ts through the toolkit's `.hostEl()` escape
// hatch (an opaque `unknown` handle cast `as never` at the call site — see
// view.ts's comment), so real DOM types (HTMLElement) are legitimate here.

import type { PlaybackBackend, PlaybackCallbacks } from "./backend-types.ts";

export interface VideoBackendOpts {
  stage: HTMLElement;
  callbacks: PlaybackCallbacks;
}

export function createVideoBackend({ stage, callbacks }: VideoBackendOpts): PlaybackBackend {
  const el = document.createElement("video");
  el.className = "flick-video";
  // Inline (was .flick-video in the classic app stylesheet — the toolkit
  // window has no app CSS): fill the stage, letterbox with contain.
  el.style.cssText =
    "display:block;max-width:100%;max-height:100%;width:100%;height:100%;object-fit:contain;background:#000";
  el.playsInline = true;
  el.preload = "metadata";
  stage.appendChild(el);

  el.addEventListener("loadedmetadata", () => callbacks.onLoaded?.());
  el.addEventListener("timeupdate", () => callbacks.onProgress?.());
  el.addEventListener("play", () => callbacks.onPlayingChange?.(true));
  el.addEventListener("pause", () => callbacks.onPlayingChange?.(false));
  el.addEventListener("ended", () => callbacks.onPlayingChange?.(false));

  async function load({ url }: { url?: string }): Promise<void> {
    el.src = url as string;
  }

  async function play(): Promise<void> {
    try {
      await el.play();
    } catch (err) {
      console.warn("[flick] video play failed:", err);
    }
  }

  function pause(): void {
    el.pause();
  }

  // Video seeks in ms — seek bar max is duration in ms.
  function seek(ms: number): void {
    el.currentTime = Math.max(0, ms / 1000);
    callbacks.onProgress?.();
  }

  function isPlaying(): boolean {
    return !el.paused && !el.ended;
  }
  function getCurrentMs(): number {
    return (el.currentTime || 0) * 1000;
  }
  function getDurationMs(): number {
    return (el.duration || 0) * 1000;
  }
  function getSeekMax(): number {
    return getDurationMs();
  }
  function getSeekValue(): number {
    return getCurrentMs();
  }

  function dispose(): void {
    try {
      el.pause();
      el.src = "";
      el.remove();
    } catch {
      /* best-effort */
    }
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
