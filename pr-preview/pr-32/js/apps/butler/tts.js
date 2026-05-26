// Butler's voice. The browser's speechSynthesis plays straight to the
// audio device and can't be routed into an AudioContext, so there's no
// way to read a real waveform from it. SAM (the 1982 Software Automatic
// Mouth) renders text to a PCM buffer we play through Web Audio
// (source → analyser → gain → destination) — which lets the robot's
// mouth draw the actual waveform while it talks, and gives Butler a
// fittingly retro robot voice.
//
// createButlerVoice() returns a per-instance voice the app owns in its
// closure state (built in setup, dropped in onQuit). No module-level
// mutable state — per the app model in CLAUDE.md.

import { SamJs } from "../../../vendor/sam/sam.mjs";

const SAMPLE_RATE = 22050; // SAM renders mono PCM at this fixed rate.

// The classic SAM timbre (its recognizable 1982 voice). The package
// README lists fun presets (Little Robot 92/60/190/190, Elf, ET, …) if
// we ever want to make the voice user-selectable.
const VOICE = { speed: 72, pitch: 64, throat: 128, mouth: 128 };

// SAM's reciter only understands letters, digits and basic punctuation,
// and throws on a bare "*". Butler wraps stage directions in asterisks
// (*poke*) — strip just the markers so the action is still spoken (as it
// was under speechSynthesis), and drop other symbols the reciter mangles.
export function sanitizeForSam(text) {
  return String(text)
    .replace(/\*/g, " ")
    .replace(/[`_~^#|<>{}[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function createButlerVoice() {
  let ctx = /** @type {AudioContext | null} */ (null);
  let analyser = /** @type {AnalyserNode | null} */ (null);
  let gain = /** @type {GainNode | null} */ (null);
  let source = /** @type {AudioBufferSourceNode | null} */ (null);
  let sam = /** @type {any} */ (null);
  let waveBuf = /** @type {Uint8Array<ArrayBuffer> | null} */ (null);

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

  function render(text) {
    const clean = sanitizeForSam(text);
    if (!clean) return null;
    if (!sam) sam = new SamJs(VOICE);
    let pcm;
    try {
      pcm = sam.buf32(clean);
    } catch (e) {
      console.warn("[butler] SAM render failed", e);
      return null;
    }
    // buf32 returns false on failure; guard non-arrays + empties too.
    if (!pcm || pcm === true || typeof pcm.length !== "number" || !pcm.length) {
      return null;
    }
    return /** @type {Float32Array} */ (pcm);
  }

  // Speak `text`. Resolves true once playback ends (or false if there was
  // nothing to render — the caller should then reveal the text instantly).
  // onStart(durationSeconds) fires when audio begins so the caller can
  // pace a time-based reveal. A fallback timer guarantees the promise
  // resolves even if a suspended AudioContext never fires `onended`
  // (autoplay policy), so the UI never wedges waiting on the voice.
  /**
   * @param {string} text
   * @param {{ onStart?: (duration: number) => void, onEnd?: () => void }} [opts]
   */
  function speak(text, { onStart, onEnd } = {}) {
    stop();
    const pcm = render(text);
    if (!pcm) {
      onEnd?.();
      return Promise.resolve(false);
    }
    const audio = ensureCtx();
    if (audio.state === "suspended") audio.resume().catch(() => {});
    const buf = audio.createBuffer(1, pcm.length, SAMPLE_RATE);
    buf.getChannelData(0).set(pcm);
    const src = audio.createBufferSource();
    src.buffer = buf;
    src.connect(/** @type {AnalyserNode} */ (analyser));
    source = src;
    const duration = pcm.length / SAMPLE_RATE;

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
    sam = null;
    waveBuf = null;
  }

  return { speak, stop, unlock, isSpeaking, getWaveform, dispose };
}
