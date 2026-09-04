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
import {
  createSpeechAudio,
  type SpeechAudio,
  type SpeechPlayback,
} from "../../sdk/platform/speech.ts";
import { readLocalStorage, writeLocalStorage } from "../../sdk/platform/storage.ts";

export { engineEntry, DEFAULT_ENGINE, VOICE_ENGINES };

// System-wide default voice, shared by apps that don't keep their own
// per-app engine preference (Butler does; Text uses this). localStorage —
// same persistence class as other lightweight UI prefs.
const PREF_KEY = "yore.tts.engine";

export function preferredEngine() {
  const id = readLocalStorage(PREF_KEY);
  if (id) return engineEntry(id).id; // normalizes unknown ids
  return DEFAULT_ENGINE;
}

export function setPreferredEngine(id: string) {
  writeLocalStorage(PREF_KEY, engineEntry(id).id);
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
  const raw = readLocalStorage(RATE_KEY);
  if (raw != null) return clampRate(raw);
  return 1;
}

export function setPreferredRate(r: number) {
  writeLocalStorage(RATE_KEY, String(clampRate(r)));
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
type TtsConfig = Readonly<Record<string, string | number | undefined>>;

interface TtsEngine {
  id: string;
  label: string;
  configure?(cfg: TtsConfig): void;
  load?(): Promise<void>;
  render(text: string): Promise<RenderResult | null>;
}

export function createVoice() {
  const audio: SpeechAudio = createSpeechAudio();
  let activePlayback: SpeechPlayback | null = null;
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

  // Lazily import + warm the engine for `id`, memoized in enginePromise so
  // repeated speak()s don't re-import. Resolves to the engine object. A
  // registry entry may carry a `config` (e.g. a SAM preset or eSpeak
  // variant) applied via the engine's configure() — several entries can
  // share one engine module that way, since only one is active at a time.
  function loadEngine(id: string): Promise<TtsEngine> {
    const entry = engineEntry(id);
    engineId = entry.id;
    const config = "config" in entry ? entry.config : undefined;
    const loadModule = entry.load;
    enginePromise = loadModule().then(async (mod) => {
      const engine = mod.default;
      if ("configure" in engine && typeof engine.configure === "function" && config)
        engine.configure(config);
      if ("load" in engine && typeof engine.load === "function") await engine.load();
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
    energyLUT = buildEnergyLUT(pcm);

    return new Promise((resolve) => {
      let done = false;
      let timer = 0;
      let playback: SpeechPlayback | null = null;
      const finish = () => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        if (playback) {
          if (playback === activePlayback) activePlayback = null;
          playback.stop();
          playback.disconnect();
        }
        onEnd?.();
        resolve(true);
      };
      playback = audio.play(
        pcm,
        sampleRate,
        rate,
        result.lowpass,
        (duration) => {
          // Pace the caller's text reveal off the real audio clock (set just
          // before start), not wall-clock — see progress().
          playDuration = duration;
          playStartedAt = audio.currentTime();
          onStart?.(duration);
        },
        finish,
      );
      activePlayback = playback;
      timer = setTimeout(finish, playback.duration * 1000 + 300);
    });
  }

  // Create + resume the AudioContext from a user gesture so the first
  // utterance isn't muted by autoplay policy. speak() runs well after the
  // wake gesture (post model-load), by which point a freshly-created
  // context would start suspended — so prime it on the click instead.
  function unlock() {
    audio.unlock();
  }

  function stop() {
    const current = activePlayback;
    if (!current) return;
    activePlayback = null;
    current.stop(); // → onended → finish() resolves the pending speak promise
  }

  function isSpeaking() {
    return !!activePlayback;
  }

  // Fraction (0..1) of the utterance's *speech* emitted so far — not raw
  // elapsed time. Take the audio-clock time position, then map it through
  // the cumulative-energy curve, so the reveal pauses during silence
  // (trailing padding, comma pauses) and tracks the actual talking. 1 = idle.
  function progress() {
    if (!activePlayback || !playDuration) return activePlayback ? 0 : 1;
    const t = Math.max(0, Math.min(1, (audio.currentTime() - playStartedAt) / playDuration));
    if (!energyLUT) return t;
    const x = t * ENERGY_BUCKETS;
    const i = Math.min(ENERGY_BUCKETS - 1, x | 0);
    return energyLUT[i] + (energyLUT[i + 1] - energyLUT[i]) * (x - i);
  }

  // Current time-domain waveform (0..255 centered on 128) into a reused
  // buffer, or null before the first utterance (no analyser yet).
  function getWaveform() {
    return audio.waveform();
  }

  function dispose() {
    stop();
    audio.dispose();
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
