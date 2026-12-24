import { fixturePromise } from "../../../std/testing/promise.ts";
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
      renew() {},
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
      const hasWritten = () => written;
      while (!hasWritten() && performance.now() < deadline) {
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
    read() {
      return fixturePromise(() => {
        reads++;
        throw new Error("unexpected asset read");
      });
    },
  })(
    "file:///private/example.wav",
    () => {},
    () => {},
  );
  try {
    const failure = await media.play().catch((error: unknown) => error);
    expect(failure.message).toBe("Unsupported audio source protocol");
    expect(reads).toBe(0);
    expect(host.resources).toBe(0);
  } finally {
    await media.dispose();
    host.dispose();
  }
});

test("HTTP audio sources use the shared asset reader for migrated local URLs", async () => {
  const source = "https://browser.example/pc/media/" + "a".repeat(64);
  let requested: string | null = null;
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
    read(path) {
      return fixturePromise(() => {
        requested = path;
        throw new Error("asset reader reached");
      });
    },
  })(
    source,
    () => {},
    () => {},
  );
  try {
    const failure = await media.play().catch((error: unknown) => error);
    expect(failure.message).toBe("asset reader reached");
    expect(requested).toBe(source);
    expect(host.resources).toBe(0);
  } finally {
    await media.dispose();
    host.dispose();
  }
});

test.skipIf(process.platform !== "darwin" || !process.env.YORE_SKIA_FFI_LIBRARY)(
  "playback speed reopens the output at a scaled rate",
  async () => {
    const opened: number[] = [];
    const driver: AudioDriver = {
      ensure() {},
      renew() {},
      open: (rate) => {
        opened.push(rate);
        return opened.length;
      },
      format() {},
      put() {},
      queued: () => 0,
      gain() {},
      readGain: () => 1,
      flush() {},
      close() {},
      dispose() {},
    };
    const host = createAudioOutput(driver);
    const media = nativeAudioMedia(host, {
      read: async (path) =>
        new Uint8Array(
          await Bun.file(new URL("../../../../" + path, import.meta.url)).arrayBuffer(),
        ),
    })(
      "blog/assets/2026-10-05-one-speech-pipeline/sam.wav",
      () => {},
      () => {},
    );
    const waitFor = async (count: number) => {
      const deadline = performance.now() + 2000;
      while (opened.length < count && performance.now() < deadline) {
        await Bun.sleep(5);
        host.pump();
      }
    };
    try {
      media.setPlaybackRate(2);
      await media.play();
      await waitFor(1);
      media.setPlaybackRate(1);
      await waitFor(2);
      expect(opened.length).toBe(2);
      expect(opened[0]).toBe(opened[1] * 2);
    } finally {
      await media.dispose();
      host.dispose();
    }
  },
);
