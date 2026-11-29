import { ensureAudio, primeAudioForGesture } from "../audio.ts";
import { getAudioCtx, getMasterGain } from "../web-audio.ts";
import type { AudioMediaFactory } from "../media-contract.ts";

/** Browser decoding/output stays in its media element; transport ownership is shared. */
export const browserAudioMedia: AudioMediaFactory = (source, emit, fail) => {
  const element = new Audio();
  element.preload = "metadata";
  let node: MediaElementAudioSourceNode | null = null;
  let gain: GainNode | null = null;
  let volume = 1;
  let disposed = false;
  const isDisposed = () => disposed;
  let revision = 0;
  element.onloadedmetadata = () => {
    emit("metadata");
  };
  element.ontimeupdate = () => {
    emit("time");
  };
  element.onended = () => {
    emit("ended");
  };
  element.onerror = () => {
    fail(
      new Error(
        element.error?.message || `Audio media error ${String(element.error?.code ?? "unknown")}`,
      ),
    );
  };
  element.src = source;
  return {
    get currentTime() {
      return element.currentTime;
    },
    get duration() {
      return Number.isFinite(element.duration) ? element.duration : 0;
    },
    async play() {
      if (disposed) throw new Error("Audio media disposed");
      const generation = ++revision;
      ensureAudio();
      const context = getAudioCtx();
      if (!context) throw new Error("Browser audio unavailable");
      if (!node) {
        node = context.createMediaElementSource(element);
        gain = context.createGain();
        gain.gain.value = volume;
        node.connect(gain);
        const master = getMasterGain();
        if (!master) throw new Error("Browser audio master gain unavailable");
        gain.connect(master);
      }
      if (context.state !== "running") {
        if (!primeAudioForGesture()) throw new Error("Audio playback requires user activation");
        await context.resume();
      }
      if (isDisposed() || generation !== revision)
        throw new DOMException("Playback cancelled", "AbortError");
      await element.play();
    },
    pause() {
      revision++;
      element.pause();
    },
    seek(seconds) {
      element.currentTime = seconds;
    },
    setPlaybackRate(value) {
      element.playbackRate = value;
    },
    setVolume(value) {
      volume = value;
      if (gain) gain.gain.value = value;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      revision++;
      element.onloadedmetadata = element.ontimeupdate = element.onended = element.onerror = null;
      element.pause();
      element.removeAttribute("src");
      element.load();
      node?.disconnect();
      gain?.disconnect();
      node = null;
      gain = null;
    },
  };
};
