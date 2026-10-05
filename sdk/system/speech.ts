import { engineEntry, DEFAULT_ENGINE, VOICE_ENGINES } from "./speech/internal/voices/index.ts";
import { createSpeechAudio } from "../platform/speech.ts";
import { readLocalStorage, writeLocalStorage } from "../platform/storage.ts";

import { ownVoice } from "./speech/internal/lifetime.ts";
import { createSynthesis } from "./speech/internal/synthesis.ts";
import { createSpeechPlayback } from "./speech/internal/playback.ts";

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

/** Shared worker synthesis and playback ownership; hosts supply only audio output. */
export function createVoice() {
  let engineId = DEFAULT_ENGINE;
  let rate = 1;
  const playback = createSpeechPlayback(createSpeechAudio(), createSynthesis());
  return {
    ...playback,
    dispose: ownVoice(playback.dispose),
    speak(text: string, options?: Parameters<typeof playback.speak>[3]) {
      return playback.speak(text, engineId, rate, options);
    },
    setEngine(id: string) {
      engineId = engineEntry(id).id;
    },
    currentEngineId: () => engineId,
    setRate(value: string | number) {
      rate = clampRate(value);
    },
  };
}
