// System text-to-speech service — any app can speak. The browser's
// speechSynthesis plays straight to the audio device and can't be routed
// into an AudioContext, so there's no way to read a real waveform from it.
// Instead each voice engine renders text to a PCM buffer played through
// Web Audio (source → lowpass → analyser → gain → destination), which
// exposes the live waveform (Butler's mouth) and real progress pacing.
//
// The engines are pluggable — speech/internal/voices/index.ts is the
// registry (SAM, eSpeak, DECtalk, MacinTalk, …). A Voice owns the audio
// graph + the currently-selected engine; setting its `voice` lazily loads a
// different one. Apps hold a Voice in their closure state (made on first
// use, dispose()d in onQuit) — several apps can speak independently.

/**
 * Speaks text aloud in one of the desktop's voices: SAM, eSpeak, DECtalk, SVOX Pico, Flite, MacinTalk.
 *
 * `Speech.say` speaks once in the voice and rate Settings ▸ Speech chose. A
 * program that talks more makes a `Voice` with `createVoice` and keeps it:
 * pick its voice and rate, hear when it starts and ends, read its waveform
 * to animate a mouth.
 *
 * @example
 * ```wren
 * import "system/speech" for Speech
 * Speech.say("Hello from Wren.")
 * for (v in Speech.voices()) System.print("%(v.id): %(v.label)")
 * ```
 *
 * @wren-service
 */

import {
  engineEntry,
  DEFAULT_ENGINE,
  VOICE_ENGINES,
  groupedEngines,
} from "./speech/internal/voices/index.ts";
import { createSpeechAudio, type SpeechAudio, type SpeechPlayback } from "../platform/speech.ts";
import { readLocalStorage, writeLocalStorage } from "../platform/storage.ts";

import { splitIntoChunks } from "./speech/internal/chunk.ts";

export { splitIntoChunks };

/** One voice the desktop can speak in. */
export interface VoiceInfo {
  /** Its id: what `Voice.voice` and `setPreferredVoice` take. */
  readonly id: string;
  /** Its name in a menu ("eSpeak — whisper"). */
  readonly label: string;
  /** Its family ("eSpeak"). */
  readonly group: string;
  /** Its name under a heading that already names the family ("whisper"). */
  readonly short: string;
  /** The phrase it was demonstrated with, when it has one (MacinTalk's). */
  readonly demo?: string;
}

/** A family of voices, for a menu with one heading per family. */
export interface VoiceGroup {
  /** The family's name ("SAM"). */
  readonly group: string;
  /** Its voices, in the desktop's order. */
  readonly voices: VoiceInfo[];
}

/**
 * The voice a new program speaks in unless Settings says otherwise.
 *
 * @example
 * ```wren
 * import "system/speech" for Speech
 * System.print(Speech.DEFAULT_VOICE) //> espeak
 * ```
 */
export const DEFAULT_VOICE = DEFAULT_ENGINE;

/**
 * Every voice, grouped by family in the desktop's order.
 *
 * @example
 * ```wren
 * import "system/speech" for Speech
 * System.print(Speech.voiceGroups()[0].group) //> SAM
 * ```
 */
export function voiceGroups(): VoiceGroup[] {
  return groupedEngines().map((g: { group: string; engines: VoiceInfo[] }) => ({
    group: g.group,
    voices: g.engines.map(info),
  }));
}

function info(e: {
  id: string;
  label: string;
  group?: string;
  short?: string;
  demo?: string;
}): VoiceInfo {
  const group = e.group || "Other";
  const prefix = `${group} — `;
  return {
    id: e.id,
    label: e.label,
    group,
    short: e.short ?? (e.label.startsWith(prefix) ? e.label.slice(prefix.length) : e.label),
    ...(e.demo ? { demo: e.demo } : {}),
  };
}

/**
 * Every voice the desktop can speak in.
 *
 * @example
 * ```wren
 * import "system/speech" for Speech
 * System.print(Speech.voices().any {|v| v.id == "sam" }) //> true
 * ```
 */
export function voices(): VoiceInfo[] {
  return VOICE_ENGINES.map(info);
}

// System-wide default voice, shared by apps that don't keep their own
// per-app voice preference (Butler does; Text uses this). localStorage —
// same persistence class as other lightweight UI prefs.
const PREF_KEY = "yore.tts.engine";

/**
 * The voice Settings ▸ Speech chose for the desktop.
 *
 * @example
 * ```wren
 * import "system/speech" for Speech
 * System.print(Speech.voices().any {|v| v.id == Speech.preferredVoice() }) //> true
 * ```
 */
export function preferredVoice(): string {
  const id = readLocalStorage(PREF_KEY);
  if (id) return engineEntry(id).id; // normalizes unknown ids
  return DEFAULT_ENGINE;
}

/** Chooses the desktop's voice (an id from `voices`; an unknown one picks the first). */
export function setPreferredVoice(id: string): void {
  writeLocalStorage(PREF_KEY, engineEntry(id).id);
}

// System-wide speaking rate (0.5–2, 1 = the engine's natural pace).
// Applied as the buffer source's playbackRate — pitch shifts with it,
// which suits the retro synths. Same persistence story as the voice.
const RATE_KEY = "yore.tts.rate";

/** The slowest speaking rate: half speed. */
export const RATE_MIN = 0.5;
/** The fastest speaking rate: twice as fast. */
export const RATE_MAX = 2;

/**
 * `rate` kept between `RATE_MIN` and `RATE_MAX` (1 when it is not a number).
 *
 * @example
 * ```wren
 * import "system/speech" for Speech
 * System.print(Speech.clampRate(5)) //> 2
 * ```
 */
export function clampRate(rate: number): number {
  const n = Number(rate);
  if (!Number.isFinite(n)) return 1;
  return Math.min(RATE_MAX, Math.max(RATE_MIN, n));
}

/**
 * The speaking rate Settings ▸ Speech chose: 1 is a voice's natural pace.
 *
 * The pitch moves with it, which suits the old synthesizers.
 */
export function preferredRate(): number {
  const raw = readLocalStorage(RATE_KEY);
  if (raw != null) return clampRate(Number(raw));
  return 1;
}

/** Chooses the desktop's speaking rate (kept between `RATE_MIN` and `RATE_MAX`). */
export function setPreferredRate(rate: number): void {
  writeLocalStorage(RATE_KEY, String(clampRate(rate)));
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

const ENERGY_BUCKETS = 256;

// Cumulative-energy curve of an utterance, bucketed by time (lut[i] =
// fraction of total |amplitude| emitted by time i/BUCKETS). progress() maps
// elapsed time → speech emitted, so a text reveal pauses through silence
// and tracks the actual talking instead of a flat chars-per-second pace.
function buildEnergyLUT(pcm: Float32Array | number[]) {
  const n = pcm.length;
  const buckets = new Float64Array(ENERGY_BUCKETS);
  for (let i = 0; i < n; i++) {
    const b = ((i / n) * ENERGY_BUCKETS) | 0;
    buckets[b < ENERGY_BUCKETS ? b : ENERGY_BUCKETS - 1] += Math.abs(pcm[i]!);
  }
  let total = 0;
  for (let b = 0; b < ENERGY_BUCKETS; b++) total += buckets[b]!;
  const lut = new Float32Array(ENERGY_BUCKETS + 1);
  if (total <= 0) {
    for (let b = 0; b <= ENERGY_BUCKETS; b++) lut[b] = b / ENERGY_BUCKETS; // linear fallback
    return lut;
  }
  let cum = 0;
  for (let b = 0; b < ENERGY_BUCKETS; b++) {
    cum += buckets[b]!;
    lut[b + 1] = cum / total;
  }
  return lut;
}

/** Makes a Voice: assigned by its static block (the constructor is private). */
let makeVoice: (signal?: AbortSignal) => Voice;

/**
 * A voice a program keeps: speak with it, pick its voice and rate, hear when it starts and ends.
 *
 * @example
 * ```wren
 * import "system/speech" for Speech
 * var v = Speech.createVoice()
 * v.voice = "sam"
 * v.rate = 1.2
 * v.onStart {|e| System.print("%(e.source == v): %(e.duration > 0)") }
 * v.speak("I am the Yore computer.")
 * //> true: true
 * v.dispose()
 * ```
 */
export class Voice {
  readonly #audio: SpeechAudio = createSpeechAudio();
  #activePlayback: SpeechPlayback | null = null;
  #playStartedAt = 0;
  #playDuration = 0;
  #energyLUT: Float32Array | null = null;
  #engineId = DEFAULT_ENGINE;
  #enginePromise: Promise<TtsEngine> | null = null;
  // Playback rate for the NEXT utterance (an in-flight one keeps the rate
  // it started with).
  #rate = 1;
  readonly #onPrepare: (() => void)[] = [];
  readonly #onStart: ((duration: number) => void)[] = [];
  readonly #onEnd: (() => void)[] = [];

  static {
    makeVoice = (signal) => new Voice(signal);
  }

  private constructor(signal?: AbortSignal) {
    if (signal?.aborted) this.dispose();
    else signal?.addEventListener("abort", () => this.dispose(), { once: true });
  }

  // Lazily import + warm the engine for `id`, memoized so repeated speak()s
  // don't re-import. A registry entry may carry a `config` (a SAM preset or
  // eSpeak variant) applied via the engine's configure() — several entries
  // share one engine module that way, since only one is active at a time.
  #loadEngine(id: string): Promise<TtsEngine> {
    const entry = engineEntry(id);
    this.#engineId = entry.id;
    const config = "config" in entry ? entry.config : undefined;
    const loadModule = entry.load;
    this.#enginePromise = loadModule().then(async (mod) => {
      const engine = mod.default;
      if ("configure" in engine && typeof engine.configure === "function" && config)
        engine.configure(config);
      if ("load" in engine && typeof engine.load === "function") await engine.load();
      return engine;
    });
    return this.#enginePromise;
  }

  /** The voice it speaks in (an id from `Speech.voices`). Changing it loads the new one on the next `speak`. */
  get voice(): string {
    return this.#engineId;
  }

  set voice(id: string) {
    const entry = engineEntry(id);
    if (entry.id !== this.#engineId) {
      this.#engineId = entry.id;
      this.#enginePromise = null;
    }
  }

  /** How fast it speaks, from `Speech.RATE_MIN` to `RATE_MAX` (1: the voice's own pace). */
  get rate(): number {
    return this.#rate;
  }

  set rate(r: number) {
    this.#rate = clampRate(r);
  }

  /**
   * Speaks `text`, and returns once it has been said (true), or at once when there was nothing to say (false).
   *
   * Speaking again cuts off what it was saying.
   */
  async speak(text: string): Promise<boolean> {
    this.stop();
    const promise = this.#enginePromise || this.#loadEngine(this.#engineId);
    // Engine import + render can take a beat (lazy bundle load on first
    // use), so let the caller show a "synthesizing" state.
    for (const fn of this.#onPrepare) fn();
    let result: RenderResult | null = null;
    try {
      const engine = await promise;
      result = await engine.render(text);
    } catch (e) {
      console.warn("[tts] voice render failed", e);
    }
    if (!result || !result.pcm || !result.pcm.length) {
      for (const fn of this.#onEnd) fn();
      return false;
    }
    const { pcm, sampleRate } = result;
    this.#energyLUT = buildEnergyLUT(pcm);

    return new Promise((resolve) => {
      let done = false;
      let timer: ReturnType<typeof setTimeout> | 0 = 0;
      let playback: SpeechPlayback | null = null;
      const finish = () => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        if (playback) {
          if (playback === this.#activePlayback) this.#activePlayback = null;
          playback.stop();
          playback.disconnect();
        }
        for (const fn of this.#onEnd) fn();
        resolve(true);
      };
      playback = this.#audio.play(
        pcm,
        sampleRate,
        this.#rate,
        result!.lowpass,
        (duration) => {
          // Pace a caller's text reveal off the real audio clock (set just
          // before start), not wall-clock — see progress().
          this.#playDuration = duration;
          this.#playStartedAt = this.#audio.currentTime();
          for (const fn of this.#onStart) fn(duration);
        },
        finish,
      );
      this.#activePlayback = playback;
      // A fallback timer guarantees the promise resolves even if a suspended
      // AudioContext never fires `onended` (autoplay policy).
      timer = setTimeout(finish, playback.duration * 1000 + 300);
    });
  }

  /**
   * Readies the sound from a click, so the first words are not held back.
   *
   * Browsers keep sound off until the user clicks or types: call it from a
   * click handler when the words will come a moment later.
   */
  unlock(): void {
    this.#audio.unlock();
  }

  /** Stops speaking now (`speak` returns). */
  stop(): void {
    const current = this.#activePlayback;
    if (!current) return;
    this.#activePlayback = null;
    current.stop(); // → onended → finish() resolves the pending speak promise
  }

  /** Whether it is speaking. */
  get speaking(): boolean {
    return !!this.#activePlayback;
  }

  /**
   * How much of what it is saying has been said, from 0 to 1 (1 when quiet).
   *
   * It follows the speech, not the clock: it holds still through pauses, so a
   * caption revealed by it keeps pace with the words.
   */
  progress(): number {
    if (!this.#activePlayback || !this.#playDuration) return this.#activePlayback ? 0 : 1;
    const t = Math.max(
      0,
      Math.min(1, (this.#audio.currentTime() - this.#playStartedAt) / this.#playDuration),
    );
    const lut = this.#energyLUT;
    if (!lut) return t;
    const x = t * ENERGY_BUCKETS;
    const i = Math.min(ENERGY_BUCKETS - 1, x | 0);
    return lut[i]! + (lut[i + 1]! - lut[i]!) * (x - i);
  }

  /** The voice's sound right now: samples from 0 to 255, silence at 128 (empty before it first speaks). */
  waveform(): number[] {
    const w = this.#audio.waveform();
    return w ? [...w] : [];
  }

  /** Fires when it starts working out how to say something (the voice may load first). */
  onPrepare(handler: () => void): void {
    this.#onPrepare.push(handler);
  }

  /** Fires when the words start, with how long they last in seconds. */
  onStart(handler: (duration: number) => void): void {
    this.#onStart.push(handler);
  }

  /** Fires when it has finished saying something, or was stopped. */
  onEnd(handler: () => void): void {
    this.#onEnd.push(handler);
  }

  /** Stops it and lets its sound go; it cannot speak after. */
  dispose(): void {
    this.stop();
    this.#audio.dispose();
  }
}

/** Makes a Voice in the desktop's voice and rate; it goes when the program ends. */
export function createVoice(options: { signal?: AbortSignal } = {}): Voice {
  const v = makeVoice(options.signal);
  v.voice = preferredVoice();
  v.rate = preferredRate();
  return v;
}

/** How `say` speaks. */
export interface SayOptions {
  /** A voice id from `voices` (the desktop's when none). */
  readonly voice?: string;
  /** A rate from `RATE_MIN` to `RATE_MAX` (the desktop's when none). */
  readonly rate?: number;
  /** Stops it when aborted (its program ended). */
  readonly signal?: AbortSignal;
}

/**
 * Says `text` once, and returns when it has been said: true, or false when there was nothing to say.
 *
 * Long text is spoken a sentence group at a time, so it starts quickly.
 *
 * @example
 * ```wren
 * import "system/speech" for Speech
 * Speech.say("Good morning.", {"voice": "dectalk", "rate": 0.9})
 * ```
 */
export async function say(text: string, options: SayOptions = {}): Promise<boolean> {
  const v = createVoice(options.signal ? { signal: options.signal } : {});
  if (options.voice) v.voice = options.voice;
  if (options.rate !== undefined) v.rate = options.rate;
  let said = false;
  try {
    for (const chunk of splitIntoChunks(text)) {
      if (options.signal?.aborted) break;
      said = (await v.speak(chunk)) || said;
    }
  } finally {
    v.dispose();
  }
  return said;
}

// Talking Alerts: whether alert dialogs are announced aloud (the announcer
// itself is internal; dialog.ts calls it).
export { alertPrefs, setAlertPrefs, alertPhrases } from "./speech/internal/alerts.ts";
export type { AlertPrefs, AlertPrefsPatch } from "./speech/internal/alerts.ts";
