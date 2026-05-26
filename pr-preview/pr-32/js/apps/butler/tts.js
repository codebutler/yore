// Butler's voice. The browser's speechSynthesis plays straight to the
// audio device and can't be routed into an AudioContext, so there's no way
// to read a real waveform from it. Instead each voice engine renders text
// to a PCM buffer we play through Web Audio (source → analyser → gain →
// destination), which lets the robot's mouth draw the actual waveform.
//
// The engine is pluggable — see voices/index.js for the registry (SAM,
// eSpeak, and the neural Piper/Kokoro). createButlerVoice() owns the audio
// graph + the currently-selected engine; setEngine() lazily loads a
// different one. The app holds the returned object in its closure state
// (built in setup, dropped in onQuit). No module-level mutable state here.

import { engineEntry, DEFAULT_ENGINE } from "./voices/index.js";

export function createButlerVoice() {
  let ctx = /** @type {AudioContext | null} */ (null);
  let analyser = /** @type {AnalyserNode | null} */ (null);
  let gain = /** @type {GainNode | null} */ (null);
  let source = /** @type {AudioBufferSourceNode | null} */ (null);
  let waveBuf = /** @type {Uint8Array<ArrayBuffer> | null} */ (null);

  let engineId = DEFAULT_ENGINE;
  let enginePromise = /** @type {Promise<any> | null} */ (null);

  function ensureCtx() {
    if (ctx) return ctx;
    const AC =
      window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
    ctx = new AC();
    analyser = ctx.createAnalyser();
    // 512 samples ≈ 23ms at 22050Hz — short enough that the mouth tracks
    // syllables, long enough to read as a waveform rather than noise.
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.6;
    gain = ctx.createGain();
    gain.gain.value = 1;
    analyser.connect(gain);
    gain.connect(ctx.destination);
    return ctx;
  }

  // Lazily import + (for neural engines) preload the engine for `id`.
  // Memoized in enginePromise so repeated speak()s don't re-import.
  // onProgress is forwarded to engine.load() so the picker can show model-
  // download progress; resolves to the engine object.
  function loadEngine(id, onProgress) {
    const entry = engineEntry(id);
    engineId = entry.id;
    enginePromise = entry.load().then(async (mod) => {
      const engine = mod.default;
      if (engine.load) await engine.load(onProgress);
      return engine;
    });
    return enginePromise;
  }

  // Switch engines cheaply — just record the id and drop the cached
  // promise so the next speak() (or preload) lazily imports the new one.
  // Avoids eagerly downloading a heavy (neural) bundle the user may not
  // speak with yet.
  function setEngine(id) {
    const entry = engineEntry(id);
    if (entry.id !== engineId) {
      engineId = entry.id;
      enginePromise = null;
    }
  }

  // Force the current engine to import + (neural) fetch its model now,
  // forwarding download progress. Used by the Settings picker so a neural
  // voice is ready before the first utterance instead of stalling it.
  function preload(onProgress) {
    if (!enginePromise) loadEngine(engineId, onProgress);
    return enginePromise;
  }

  function currentEngineId() {
    return engineId;
  }

  // Speak `text`. Resolves true once playback ends, false if there was
  // nothing to render (caller then reveals the text instantly). onStart
  // (durationSeconds) fires when audio begins so the caller can pace a
  // time-based reveal. A fallback timer guarantees the promise resolves
  // even if a suspended AudioContext never fires `onended` (autoplay
  // policy), so the UI never wedges waiting on the voice.
  /**
   * @param {string} text
   * @param {{ onPrepare?: () => void, onStart?: (duration: number) => void, onEnd?: () => void }} [opts]
   * @returns {Promise<boolean>}
   */
  async function speak(text, { onPrepare, onStart, onEnd } = {}) {
    stop();
    if (!enginePromise) loadEngine(engineId);
    // Engine import + render can take a while (neural model download /
    // inference), so let the caller show a "synthesizing" state.
    onPrepare?.();
    let result = null;
    try {
      const engine = await enginePromise;
      result = await engine.render(text);
    } catch (e) {
      console.warn("[butler] voice render failed", e);
    }
    if (!result || !result.pcm || !result.pcm.length) {
      onEnd?.();
      return false;
    }
    const { pcm, sampleRate } = result;
    const audio = ensureCtx();
    if (audio.state === "suspended") audio.resume().catch(() => {});
    const buf = audio.createBuffer(1, pcm.length, sampleRate);
    buf.getChannelData(0).set(pcm);
    const src = audio.createBufferSource();
    src.buffer = buf;
    src.connect(/** @type {AnalyserNode} */ (analyser));
    source = src;
    const duration = pcm.length / sampleRate;

    return new Promise((resolve) => {
      let done = false;
      let timer = 0;
      const finish = () => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        if (source === src) source = null;
        try {
          src.stop();
        } catch (e) {
          /* already stopped/ended */
        }
        try {
          src.disconnect();
        } catch (e) {
          /* already disconnected */
        }
        onEnd?.();
        resolve(true);
      };
      src.onended = finish;
      timer = setTimeout(finish, duration * 1000 + 300);
      onStart?.(duration);
      src.start();
    });
  }

  // Create + resume the AudioContext from a user gesture so the first
  // utterance isn't muted by autoplay policy. speak() runs well after the
  // wake gesture (post model-load), by which point a freshly-created
  // context would start suspended — so prime it on the click instead.
  function unlock() {
    const audio = ensureCtx();
    if (audio.state === "suspended") audio.resume().catch(() => {});
  }

  function stop() {
    const s = source;
    if (!s) return;
    source = null;
    try {
      s.stop(); // → onended → finish() resolves the pending speak promise
    } catch (e) {
      /* already stopped */
    }
  }

  function isSpeaking() {
    return !!source;
  }

  // Current time-domain waveform (0..255 centered on 128) into a reused
  // buffer, or null before the first utterance (no analyser yet).
  function getWaveform() {
    if (!analyser) return null;
    if (!waveBuf || waveBuf.length !== analyser.fftSize) {
      waveBuf = new Uint8Array(analyser.fftSize);
    }
    analyser.getByteTimeDomainData(waveBuf);
    return waveBuf;
  }

  function dispose() {
    stop();
    if (ctx) {
      ctx.close().catch(() => {});
      ctx = null;
      analyser = null;
      gain = null;
    }
    waveBuf = null;
  }

  return {
    speak,
    stop,
    unlock,
    isSpeaking,
    getWaveform,
    dispose,
    setEngine,
    preload,
    currentEngineId,
  };
}
