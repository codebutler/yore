// Type sibling for mespeak.mjs. Hand-written: `mespeak` ships no type
// declarations, and the export surface here is our own wrapper anyway
// (entry.mjs defines speakToWav itself). Keep in sync with entry.mjs.
/**
 * Render `text` to a PCM WAV ArrayBuffer (22050 Hz, 16-bit mono), or null
 * on failure. `opts` are meSpeak speak options for voice variants — e.g.
 * { variant: 'f2' }, { variant: 'whisper' }, or { pitch, speed }.
 */
export function speakToWav(
  text: string,
  opts?: { variant?: string; pitch?: number; speed?: number; amplitude?: number; wordgap?: number },
): ArrayBuffer | null;
