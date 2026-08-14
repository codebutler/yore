// js/apps/flick/asciimation-backend.ts — ASCIImation playback backend. Wraps
// frame parsing + setTimeout-scheduled rendering behind the shared player
// interface used by view.ts. Constructed once per loaded movie and disposed
// when the movie changes.
//
// DOM-free (checked with the no-DOM lib by tsconfig.nodom.json): reached from
// the DOM-free view.ts through the toolkit's `.hostEl()` escape hatch (an
// opaque `Host` handle — see view.ts's comment), unwrapped via `Host.node()`.

import type { El, Host } from "../../../sdk/platform/dom.ts";
import {
  parseAsciimation,
  totalDurationMs,
  TICK_MS,
  type AsciimationFrame,
} from "./asciimation.ts";
import type { PlaybackBackend, PlaybackCallbacks } from "./backend-types.ts";

export interface AsciimationBackendOpts {
  screen: Host | null;
  callbacks: PlaybackCallbacks;
}

export interface AsciimationBackend extends PlaybackBackend {
  getFrameIdx(): number;
  getFrameCount(): number;
}

export function createAsciimationBackend({
  screen: screenEl,
  callbacks,
}: AsciimationBackendOpts): AsciimationBackend {
  // `.hostEl()` fires synchronously during view construction, well before a
  // backend is ever created (on the user's first play action) — same
  // guaranteed-non-null posture as every other `.hostEl()` consumer.
  const screen: El = screenEl!.node();
  let frames: AsciimationFrame[] | null = null;
  let idx = 0;
  let totalMs = 0;
  let playing = false;
  let timerId: number | null = null;

  async function load({ file }: { file?: string }): Promise<void> {
    if (!file) throw new Error("asciimation backend requires a file");
    const res = await fetch(file);
    if (!res.ok) throw new Error("HTTP " + res.status);
    const text = await res.text();
    frames = parseAsciimation(text);
    if (!frames.length) throw new Error("no frames parsed");
    totalMs = totalDurationMs(frames);
    idx = 0;
    renderFrame(0);
    callbacks.onLoaded?.();
  }

  async function play(): Promise<void> {
    if (!frames || frames.length === 0) return;
    playing = true;
    callbacks.onPlayingChange?.(true);
    scheduleNext();
  }

  function pause(): void {
    playing = false;
    callbacks.onPlayingChange?.(false);
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
  }

  // Asciimation seeks by frame index — keeps frame-by-frame scrubbing
  // snappy. The seek bar uses index units (0..frames.length-1).
  function seek(frameIdx: number): void {
    if (!frames) return;
    const i = Math.max(0, Math.min(frames.length - 1, Math.round(frameIdx)));
    idx = i;
    renderFrame(i);
    callbacks.onProgress?.();
  }

  function isPlaying(): boolean {
    return playing;
  }
  function getCurrentMs(): number {
    return frames ? frames[idx].startMs : 0;
  }
  function getDurationMs(): number {
    return totalMs;
  }
  function getSeekMax(): number {
    return frames ? frames.length - 1 : 0;
  }
  function getSeekValue(): number {
    return idx;
  }

  function dispose(): void {
    pause();
    frames = null;
  }

  function scheduleNext(): void {
    if (!playing || !frames) return;
    const frame = frames[idx];
    const dwell = frame.delay * TICK_MS;
    timerId = setTimeout(() => {
      if (!frames) return;
      idx = (idx + 1) % frames.length;
      renderFrame(idx);
      callbacks.onProgress?.();
      scheduleNext();
    }, dwell);
  }

  function renderFrame(i: number): void {
    if (frames) screen.text(frames[i].body);
  }

  return {
    kind: "asciimation",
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
    // ASCIImation-specific: progress mode wants frame counts.
    getFrameIdx: () => idx,
    getFrameCount: () => (frames ? frames.length : 0),
  };
}
