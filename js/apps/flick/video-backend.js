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
  // Was `.flick-video` — fill stage, contain to preserve aspect, black bg.
  el.style.display = "block";
  el.style.maxWidth = "100%";
  el.style.maxHeight = "100%";
  el.style.width = "100%";
  el.style.height = "100%";
  el.style.objectFit = "contain";
  el.style.background = "#000";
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
