// The sound that tells which side is which: a note at the left, then a higher
// one at the right, as 16 bits in stereo.
export const TEST_RATE = 48_000;

const NOTE_SEC = 0.45;
const NOTES = [
  { side: 0, hertz: 523.25 },
  { side: 1, hertz: 659.25 },
];

export function testSound(): Uint8Array {
  const length = Math.round(NOTE_SEC * TEST_RATE);
  const samples = new Int16Array(length * NOTES.length * 2);
  NOTES.forEach(({ side, hertz }, at) => {
    for (let i = 0; i < length; i++) {
      const sec = i / TEST_RATE;
      // It begins without a click, and rings out.
      const loud = Math.min(1, sec / 0.005) * Math.exp(-sec * 9);
      const wave = Math.sin(2 * Math.PI * hertz * sec) + Math.sin(4 * Math.PI * hertz * sec) / 4;
      samples[(at * length + i) * 2 + side] = Math.round(wave * loud * 12_000);
    }
  });
  return new Uint8Array(samples.buffer);
}
