// System text-to-speech service — any app can speak. The browser's
// speechSynthesis plays straight to the audio device and can't be routed
// into an AudioContext, so there's no way to read a real waveform from it.
// Instead each voice engine renders text to a PCM buffer played through
// Web Audio (source → lowpass → analyser → gain → destination), which
// exposes the live waveform (Butler's mouth) and real progress pacing.
//
// The engine is pluggable — see voices/index.js for the registry (SAM,
// eSpeak, DECtalk, MacinTalk, …). createVoice() owns the audio graph + the
// currently-selected engine; setEngine() lazily loads a different one.
// Apps hold the returned object in their closure state (built on first
// use, dispose()d in onQuit) — no module-level mutable state here, so
// several apps can speak independently (hoisted from js/apps/butler/).

import { engineEntry, DEFAULT_ENGINE, VOICE_ENGINES } from "./voices/index.ts";
import type { LegacyAudioWindow } from "../../sdk/platform/types/browser.ts";

export { engineEntry, DEFAULT_ENGINE, VOICE_ENGINES };

// System-wide default voice, shared by apps that don't keep their own
// per-app engine preference (Butler does; Text uses this). localStorage —
// same persistence class as other lightweight UI prefs.
const PREF_KEY = "yore.tts.engine";

export function preferredEngine() {
  try {
    const id = localStorage.getItem(PREF_KEY);
    if (id) return engineEntry(id).id; // normalizes unknown ids
  } catch {}
  return DEFAULT_ENGINE;
}

export function setPreferredEngine(id: string) {
  try {
    localStorage.setItem(PREF_KEY, engineEntry(id).id);
  } catch {}
}

// System-wide speaking rate (0.5–2, 1 = the engine's natural pace).
// Applied as the buffer source's playbackRate — pitch shifts with it,
// which suits the retro synths. Same persistence story as the engine.
const RATE_KEY = "yore.tts.rate";
export const RATE_MIN = 0.5;
export const RATE_MAX = 2;

export function clampRate(r: string | number) {
  const n = Number(r);
  if (!Number.isFinite(n)) return 1;
  return Math.min(RATE_MAX, Math.max(RATE_MIN, n));
}

export function preferredRate() {
  try {
    const raw = localStorage.getItem(RATE_KEY);
    if (raw != null) return clampRate(raw);
  } catch {}
  return 1;
}

export function setPreferredRate(r: number) {
  try {
    localStorage.setItem(RATE_KEY, String(clampRate(r)));
  } catch {}
}

// Synthesis result every voice engine's render() resolves to.
interface RenderResult {
  pcm: Float32Array | number[];
  sampleRate: number;
  lowpass?: number;
}

// Structural shape of a loaded voice engine module's default export. Entries
// vary (configure/load are both optional — see voices/index.ts), so this is
// the seam that gives the loaded module a single real type here.
interface TtsEngine {
  id: string;
  label: string;
  configure?(cfg: unknown): void;
  load?(): Promise<void>;
  render(text: string): Promise<RenderResult | null>;
}

export function createVoice() {
  let ctx: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  let lowpass: BiquadFilterNode | null = null;
  let gain: GainNode | null = null;
  let source: AudioBufferSourceNode | null = null;
  let waveBuf: Uint8Array<ArrayBuffer> | null = null;
  let playStartedAt = 0;
  let playDuration = 0;
  // Cumulative-energy curve of the current utterance, bucketed by time
  // (lut[i] = fraction of total |amplitude| emitted by time i/BUCKETS).
  // progress() maps elapsed time → speech-emitted, so the text reveal
  // pauses through silence and tracks the actual talking instead of a flat
  // chars-per-second pace.
  let energyLUT: Float32Array | null = null;
  const ENERGY_BUCKETS = 256;

  function buildEnergyLUT(pcm: Float32Array | number[]) {
    const n = pcm.length;
    const buckets = new Float64Array(ENERGY_BUCKETS);
    for (let i = 0; i < n; i++) {
      const b = ((i / n) * ENERGY_BUCKETS) | 0;
      buckets[b < ENERGY_BUCKETS ? b : ENERGY_BUCKETS - 1] += Math.abs(pcm[i]);
    }
    let total = 0;
    for (let b = 0; b < ENERGY_BUCKETS; b++) total += buckets[b];
    const lut = new Float32Array(ENERGY_BUCKETS + 1);
    if (total <= 0) {
      for (let b = 0; b <= ENERGY_BUCKETS; b++) lut[b] = b / ENERGY_BUCKETS; // linear fallback
      return lut;
    }
    let cum = 0;
    for (let b = 0; b < ENERGY_BUCKETS; b++) {
      cum += buckets[b];
      lut[b + 1] = cum / total;
    }
    return lut;
  }

  let engineId = DEFAULT_ENGINE;
  let enginePromise: Promise<TtsEngine> | null = null;
  // Playback rate for the NEXT utterance (applied per speak(); an in-flight
  // one keeps the rate it started with). Apps sync it from preferredRate().
  let rate = 1;

  function ensureCtx() {
    if (ctx) return ctx;
    const AC = window.AudioContext || (window as LegacyAudioWindow).webkitAudioContext;
    if (!AC) throw new Error("Web Audio is not supported by this browser");
    ctx = new AC();
    analyser = ctx.createAnalyser();
    // 512 samples ≈ 23ms at 22050Hz — short enough that the mouth tracks
    // syllables, long enough to read as a waveform rather than noise.
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.6;
    // Gentle low-pass: tames the high-frequency grit of the cruder synths
    // (SAM especially). Cutoff is set per-utterance from the engine's
    // `lowpass` hint (Nyquist = effectively off) in speak().
    lowpass = ctx.createBiquadFilter();
    lowpass.type = "lowpass";
    lowpass.frequency.value = ctx.sampleRate / 2;
    gain = ctx.createGain();
    gain.gain.value = 1;
    lowpass.connect(analyser);
    analyser.connect(gain);
    gain.connect(ctx.destination);
    return ctx;
  }

  // Lazily import + warm the engine for `id`, memoized in enginePromise so
  // repeated speak()s don't re-import. Resolves to the engine object. A
  // registry entry may carry a `config` (e.g. a SAM preset or eSpeak
  // variant) applied via the engine's configure() — several entries can
  // share one engine module that way, since only one is active at a time.
  function loadEngine(id: string): Promise<TtsEngine> {
    const entry = engineEntry(id);
    engineId = entry.id;
    const config: unknown = (entry as { config?: unknown }).config;
    const loadModule = entry.load as () => Promise<{ default: TtsEngine }>;
    enginePromise = loadModule().then(async (mod) => {
      const engine = mod.default;
      if (engine.configure) engine.configure(config);
      if (engine.load) await engine.load();
      return engine;
    });
    return enginePromise;
  }

  // Switch engines cheaply — just record the id and drop the cached promise
  // so the next speak() lazily imports the new one (avoids loading a bundle
  // the user may not speak with yet).
  function setEngine(id: string) {
    const entry = engineEntry(id);
    if (entry.id !== engineId) {
      engineId = entry.id;
      enginePromise = null;
    }
  }

  function currentEngineId() {
    return engineId;
  }

  function setRate(r: string | number) {
    rate = clampRate(r);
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
  async function speak(
    text: string,
    {
      onPrepare,
      onStart,
      onEnd,
    }: { onPrepare?: () => void; onStart?: (duration: number) => void; onEnd?: () => void } = {},
  ): Promise<boolean> {
    stop();
    const promise = enginePromise || loadEngine(engineId);
    // Engine import + render can take a beat (lazy bundle load on first
    // use), so let the caller show a "synthesizing" state.
    onPrepare?.();
    let result: RenderResult | null = null;
    try {
      const engine = await promise;
      result = await engine.render(text);
    } catch (e) {
      console.warn("[tts] voice render failed", e);
    }
    if (!result || !result.pcm || !result.pcm.length) {
      onEnd?.();
      return false;
    }
    const { pcm, sampleRate } = result;
    const audio = ensureCtx();
    if (audio.state === "suspended") audio.resume().catch(() => {});
    energyLUT = buildEnergyLUT(pcm);
    // Engine-specified low-pass cutoff (Hz), else Nyquist = pass-through.
    (lowpass as BiquadFilterNode).frequency.value = result.lowpass || audio.sampleRate / 2;
    const buf = audio.createBuffer(1, pcm.length, sampleRate);
    buf.getChannelData(0).set(pcm);
    const src = audio.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    src.connect(lowpass as BiquadFilterNode);
    source = src;
    // Wall-clock duration — rate stretches/shrinks it, and progress()/the
    // fallback timer pace off this, so both stay in sync with what's heard.
    const duration = pcm.length / sampleRate / rate;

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
        } catch {
          /* already stopped/ended */
        }
        try {
          src.disconnect();
        } catch {
          /* already disconnected */
        }
        onEnd?.();
        resolve(true);
      };
      src.onended = finish;
      timer = setTimeout(finish, duration * 1000 + 300);
      // Pace the caller's text reveal off the real audio clock (set just
      // before start), not wall-clock — see progress().
      playDuration = duration;
      playStartedAt = audio.currentTime;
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
    } catch {
      /* already stopped */
    }
  }

  function isSpeaking() {
    return !!source;
  }

  // Fraction (0..1) of the utterance's *speech* emitted so far — not raw
  // elapsed time. Take the audio-clock time position, then map it through
  // the cumulative-energy curve, so the reveal pauses during silence
  // (trailing padding, comma pauses) and tracks the actual talking. 1 = idle.
  function progress() {
    if (!ctx || !source || !playDuration) return source ? 0 : 1;
    const t = Math.max(0, Math.min(1, (ctx.currentTime - playStartedAt) / playDuration));
    if (!energyLUT) return t;
    const x = t * ENERGY_BUCKETS;
    const i = Math.min(ENERGY_BUCKETS - 1, x | 0);
    return energyLUT[i] + (energyLUT[i + 1] - energyLUT[i]) * (x - i);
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
      lowpass = null;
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
    progress,
    dispose,
    setEngine,
    currentEngineId,
    setRate,
  };
}
