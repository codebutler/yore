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

import { systemPreference } from "../platform/system-preferences.ts";
import {
  engineEntry,
  DEFAULT_ENGINE,
  VOICE_ENGINES,
  groupedEngines,
} from "./speech/internal/voices/index.ts";
import { createSpeechAudio } from "../platform/speech.ts";
import { readLocalStorage, writeLocalStorage } from "../platform/storage.ts";

import { splitIntoChunks } from "./speech/internal/chunk.ts";
import { ownVoice } from "./speech/internal/lifetime.ts";
import { createSynthesis } from "./speech/internal/synthesis.ts";
import { createSpeechPlayback } from "./speech/internal/playback.ts";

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
const PREF_KEY = systemPreference("yore.tts.engine");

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
const RATE_KEY = systemPreference("yore.tts.rate");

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
  const n = rate;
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
  // Synthesis runs in a worker (speech/internal/synthesis.ts); playback owns
  // the utterance and its audio graph; the desktop session owns the voice's
  // disposal (speech/internal/lifetime.ts).
  readonly #playback = createSpeechPlayback(createSpeechAudio(), createSynthesis());
  readonly #dispose = ownVoice(this.#playback.dispose.bind(this.#playback));
  #engineId = DEFAULT_ENGINE;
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
    else
      signal?.addEventListener(
        "abort",
        () => {
          this.dispose();
        },
        { once: true },
      );
  }

  /** The voice it speaks in (an id from `Speech.voices`). Changing it loads the new one on the next `speak`. */
  get voice(): string {
    return this.#engineId;
  }

  set voice(id: string) {
    this.#engineId = engineEntry(id).id;
  }

  /** How fast it speaks, from `Speech.RATE_MIN` to `RATE_MAX` (1: the voice's own pace). */
  get rate(): number {
    return this.#rate;
  }

  set rate(r: number) {
    this.#rate = clampRate(r);
  }

  /**
   * Speaks `text`, and returns once it has been said (true), or false when there was nothing to say or it was cut off.
   *
   * Speaking again cuts off what it was saying.
   */
  speak(text: string): Promise<boolean> {
    return this.#playback.speak(text, this.#engineId, this.#rate, {
      onPrepare: () => {
        for (const fn of this.#onPrepare) fn();
      },
      onStart: (duration) => {
        for (const fn of this.#onStart) fn(duration);
      },
      onEnd: () => {
        for (const fn of this.#onEnd) fn();
      },
    });
  }

  /**
   * Readies the sound from a click, so the first words are not held back.
   *
   * Browsers keep sound off until the user clicks or types: call it from a
   * click handler when the words will come a moment later.
   */
  unlock(): void {
    this.#playback.unlock();
  }

  /** Stops speaking now (`speak` returns). */
  stop(): void {
    this.#playback.stop();
  }

  /** Whether it is speaking. */
  get speaking(): boolean {
    return this.#playback.isSpeaking();
  }

  /**
   * How much of what it is saying has been said, from 0 to 1 (1 when quiet).
   *
   * It follows the speech, not the clock: it holds still through pauses, so a
   * caption revealed by it keeps pace with the words.
   */
  progress(): number {
    return this.#playback.progress();
  }

  /** The voice's sound right now: samples from 0 to 255, silence at 128 (empty before it first speaks). */
  waveform(): number[] {
    const w = this.#playback.getWaveform();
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
    this.#dispose().catch((error: unknown) => {
      console.error("[speech] voice disposal failed", error);
    });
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
