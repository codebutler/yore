import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { createAudioDecoder } from "./decoder-client.ts";

const native = test.skipIf(
  process.platform === "linux"
    ? !process.env.YORE_MEDIA_LIBRARY
    : process.platform !== "darwin" || !process.env.YORE_SKIA_FFI_LIBRARY,
);
for (const [path, channels, rate] of [
  ["../../../../blog/assets/2026-10-05-one-speech-pipeline/sam.wav", 1, 22050],
  ["../../../../vendor/tuxracer/assets/music/winning.mp3", 2, 44100],
] as const) {
  native(`system decoder worker opens, reads bounded PCM, seeks and closes ${path}`, async () => {
    const bytes = await readFile(new URL(path, import.meta.url));
    const decoder = createAudioDecoder(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    );
    try {
      const format = await decoder.ready;
      expect(format.channels).toBe(channels);
      expect(format.sampleRate).toBe(rate);
      expect(format.duration).toBeGreaterThan(1);
      const initial = await decoder.read(2048);
      expect(initial.length).toBe(channels);
      expect(initial[0].length).toBe(2048);
      expect(initial.some((c) => c.some((v) => v !== 0))).toBe(true);
      await decoder.seek(0);
      const repeated = await decoder.read(2048);
      // Lossy codecs may include decoder preroll; waveform remains valid after seek.
      expect(repeated.every((c) => c.every(Number.isFinite))).toBe(true);
      if (channels === 1) expect(repeated).toEqual(initial);
      await decoder.seek(format.duration);
      expect((await decoder.read(512))[0].length).toBe(0);
      const invalidRead = await decoder.read(8193).catch((error: unknown) => error);
      expect(invalidRead.message).toContain("read size");
    } finally {
      await decoder.dispose();
    }
    await decoder.dispose();
    {
      expect(decoder.read(1)).rejects.toThrow("closed");
      await Promise.resolve();
    }
  });
}
native(
  "invalid source failure survives worker transport and cleanup; close during open is awaited",
  async () => {
    const invalid = createAudioDecoder(new ArrayBuffer(32));
    {
      expect(invalid.ready).rejects.toThrow("Open audio file");
      await Promise.resolve();
    }
    await invalid.dispose();
    const bytes = await readFile(
      new URL("../../../../vendor/tuxracer/assets/music/winning.mp3", import.meta.url),
    );
    const decoder = createAudioDecoder(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    );
    const closing = decoder.dispose();
    await decoder.ready;
    await closing;
  },
);
native("a jump lands on the frame asked for", async () => {
  const bytes = await readFile(
    new URL("../../../../blog/assets/2026-10-05-one-speech-pipeline/sam.wav", import.meta.url),
  );
  const decoder = createAudioDecoder(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  );
  try {
    const { sampleRate } = await decoder.ready;
    const [whole] = await decoder.read(8192);
    await decoder.seek(3000 / sampleRate);
    const [after] = await decoder.read(1024);
    expect(after).toEqual(whole.slice(3000, 4024));
  } finally {
    await decoder.dispose();
  }
});
