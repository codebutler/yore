// eSpeak voice for Butler, via meSpeak — a vanilla-JS (asm.js) port of
// eSpeak by masswerk. Renders text to a PCM WAV (22050 Hz, 16-bit mono)
// entirely in-process; Butler decodes the WAV (js/apps/butler/voices/
// wav.js) and plays the samples through Web Audio for the waveform mouth.
//
// The 570KB config and the en-US voice are imported as objects and loaded
// at import time — loadConfig/loadVoice accept objects, so there's no
// runtime XHR and the bundle is fully self-contained.
//
// LICENSE NOTE (durable — SOURCE.md/LICENSE are regenerated on re-vendor,
// this comment is not): meSpeak and the underlying eSpeak are GPL. pc is
// otherwise permissively licensed; this engine is opt-in (only loaded when
// the user picks the eSpeak voice). See vendor/mespeak/LICENSE.

import meSpeak from "mespeak";
import config from "mespeak/src/mespeak_config.json";
import voice from "mespeak/voices/en/en-us.json";

meSpeak.loadConfig(config);
meSpeak.loadVoice(voice);

/**
 * Render `text` to a PCM WAV ArrayBuffer, or null on failure. `opts` are
 * meSpeak speak options for voice variants — e.g. { variant: 'f2' } for a
 * female timbre, { variant: 'whisper' }, or { pitch, speed }.
 * @param {string} text
 * @param {object} [opts]
 * @returns {ArrayBuffer | null}
 */
export function speakToWav(text, opts) {
  // rawdata:'mixed' hits exportStream's default branch → a real
  // ArrayBuffer. (Don't use 'buffer': that does `new Buffer(...)`, which
  // ReferenceErrors in the browser where Node's Buffer doesn't exist.)
  const wav = meSpeak.speak(text, { rawdata: "mixed", ...(opts || {}) });
  if (!wav) return null;
  if (wav instanceof ArrayBuffer) return wav;
  // Defensive: if some build hands back a typed-array view instead.
  return wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength);
}
