// HTML5 video playback backend. Wraps a <video> element behind the
// same interface the asciimation backend exposes — Flick's transport
// UI doesn't know which kind it's driving. Constructed when an
// OS-dragged video opens; disposed when the movie changes.

/**
 * @param {{ stage: HTMLElement, callbacks: {
 *   onLoaded?: () => void,
 *   onProgress?: () => void,
 *   onPlayingChange?: (playing: boolean) => void,
 * } }} opts
 */
export function createVideoBackend({ stage, callbacks }) {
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

  async function load({ url }) {
    el.src = url;
  }

  async function play() {
    try {
      await el.play();
    } catch (err) {
      console.warn("[flick] video play failed:", err);
    }
  }

  function pause() {
    el.pause();
  }

  // Video seeks in ms — seek bar max is duration in ms.
  function seek(ms) {
    el.currentTime = Math.max(0, ms / 1000);
    callbacks.onProgress?.();
  }

  function isPlaying() {
    return !el.paused && !el.ended;
  }
  function getCurrentMs() {
    return (el.currentTime || 0) * 1000;
  }
  function getDurationMs() {
    return (el.duration || 0) * 1000;
  }
  function getSeekMax() {
    return getDurationMs();
  }
  function getSeekValue() {
    return getCurrentMs();
  }

  function dispose() {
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
