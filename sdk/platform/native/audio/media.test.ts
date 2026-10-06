import { expect, test } from "bun:test";
import { createAudioOutput, type AudioDriver } from "./output.ts";
import { nativeAudioMedia } from "./media.ts";

test.skipIf(process.platform !== "darwin" || !process.env.YORE_SKIA_FFI_LIBRARY)(
  "pause still closes output after a queue-query failure",
  async () => {
    const failure = new Error("device queue failed");
    let broken = false,
      written = false,
      closed = 0;
    const driver: AudioDriver = {
      ensure() {},
      open: () => 1,
      format() {},
      put() {
        written = true;
      },
      queued() {
        if (broken) throw failure;
        return 0;
      },
      gain() {},
      readGain: () => 1,
      flush() {},
      close() {
        closed++;
      },
      dispose() {},
    };
    const host = createAudioOutput(driver);
    const errors: unknown[] = [];
    const media = nativeAudioMedia(host, {
      read: async (path) =>
        new Uint8Array(
          await Bun.file(new URL("../../../../" + path, import.meta.url)).arrayBuffer(),
        ),
    })(
      "blog/assets/2026-10-05-one-speech-pipeline/sam.wav",
      () => {},
      (error) => errors.push(error),
    );
    try {
      await media.play();
      const deadline = performance.now() + 2000;
      while (!written && performance.now() < deadline) {
        await Bun.sleep(5);
        host.pump();
      }
      expect(written).toBe(true);
      broken = true;
      let caught: unknown;
      try {
        media.pause();
      } catch (error) {
        caught = error;
      }
      expect(caught).toBe(failure);
      expect(closed).toBe(1);
      expect(host.resources).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await media.dispose();
      host.dispose();
    }
  },
);

test("audio sources reject host-file URLs before opening a decoder", async () => {
  let reads = 0;
  const host = createAudioOutput({
    ensure() {
      throw new Error("unexpected output");
    },
    open() {
      throw new Error("unexpected stream");
    },
    format() {},
    put() {},
    queued: () => 0,
    gain() {},
    readGain: () => 1,
    flush() {},
    close() {},
    dispose() {},
  });
  const media = nativeAudioMedia(host, {
    async read() {
      reads++;
      throw new Error("unexpected asset read");
    },
  })(
    "file:///private/example.wav",
    () => {},
    () => {},
  );
  try {
    const failure = await media.play().catch((error) => error);
    expect(failure.message).toBe("Unsupported audio source protocol");
    expect(reads).toBe(0);
    expect(host.resources).toBe(0);
  } finally {
    await media.dispose();
    host.dispose();
  }
});
