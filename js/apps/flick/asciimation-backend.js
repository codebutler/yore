// ASCIImation playback backend. Wraps frame parsing + setTimeout-
// scheduled rendering behind the shared player interface used by
// index.js. Constructed once per loaded movie and disposed when the
// movie changes.

import { parseAsciimation, totalDurationMs, TICK_MS } from "./asciimation.js";

/**
 * @param {{ stage: HTMLElement, screen: HTMLElement, callbacks: {
 *   onLoaded?: () => void,
 *   onProgress?: () => void,
 *   onPlayingChange?: (playing: boolean) => void,
 * } }} opts
 */
export function createAsciimationBackend({ screen, callbacks }) {
  let frames = null;
  let idx = 0;
  let totalMs = 0;
  let playing = false;
  let timerId = null;

  async function load({ file }) {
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

  async function play() {
    if (!frames || frames.length === 0) return;
    playing = true;
    callbacks.onPlayingChange?.(true);
    scheduleNext();
  }

  function pause() {
    playing = false;
    callbacks.onPlayingChange?.(false);
    if (timerId) {
      clearTimeout(timerId);
      timerId = null;
    }
  }

  // Asciimation seeks by frame index — keeps frame-by-frame scrubbing
  // snappy. The seek bar uses index units (0..frames.length-1).
  function seek(frameIdx) {
    if (!frames) return;
    const i = Math.max(0, Math.min(frames.length - 1, Math.round(frameIdx)));
    idx = i;
    renderFrame(i);
    callbacks.onProgress?.();
  }

  function isPlaying() {
    return playing;
  }
  function getCurrentMs() {
    return frames ? frames[idx].startMs : 0;
  }
  function getDurationMs() {
    return totalMs;
  }
  function getSeekMax() {
    return frames ? frames.length - 1 : 0;
  }
  function getSeekValue() {
    return idx;
  }

  function dispose() {
    pause();
    frames = null;
  }

  function scheduleNext() {
    if (!playing || !frames) return;
    const frame = frames[idx];
    const dwell = frame.delay * TICK_MS;
    timerId = setTimeout(() => {
      idx = (idx + 1) % frames.length;
      renderFrame(idx);
      callbacks.onProgress?.();
      scheduleNext();
    }, dwell);
  }

  function renderFrame(i) {
    if (screen && frames) screen.textContent = frames[i].body;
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
