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
 * Render `text` to a PCM WAV ArrayBuffer, or null on failure.
 * @param {string} text
 * @returns {ArrayBuffer | null}
 */
export function speakToWav(text) {
  const wav = meSpeak.speak(text, { rawdata: "buffer" });
  if (!wav) return null;
  // Browser returns an ArrayBuffer; normalise just in case a typed-array
  // view comes back (e.g. under Node during tests).
  if (wav instanceof ArrayBuffer) return wav;
  return wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength);
}
