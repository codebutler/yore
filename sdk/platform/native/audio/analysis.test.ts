import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { createAudioOutput, type AudioDriver } from "./output.ts";
import { bindAudioHost } from "../../audio-host.ts";
import { hasAnalysers, readFrequencyData, readWaveData } from "../../audio.ts";

function fixture() {
  let now = 0,
    id = 0;
  const streams = new Map<number, { bytes: number; gain: number }>();
  const driver: AudioDriver = {
    ensure() {},
    renew() {},
    open() {
      streams.set(++id, { bytes: 0, gain: 1 });
      return id;
    },
    format() {},
    put(id, data) {
      requireFixture(streams.get(id), "analysis.test.ts:18: expected streams.get(id)").bytes +=
        data.byteLength;
    },
    queued: (id) =>
      requireFixture(streams.get(id), "analysis.test.ts:20: expected streams.get(id)").bytes,
    gain(id, gain) {
      requireFixture(streams.get(id), "analysis.test.ts:22: expected streams.get(id)").gain = gain;
    },
    readGain: (id) =>
      requireFixture(streams.get(id), "analysis.test.ts:24: expected streams.get(id)").gain,
    flush() {},
    close(id) {
      streams.delete(id);
    },
    dispose() {},
  };
  return {
    host: createAudioOutput(driver, () => now),
    streams,
    advance(seconds: number) {
      now += seconds;
    },
    consume(frames: number, channels = 1) {
      for (const s of streams.values()) s.bytes -= frames * channels * 4;
    },
  };
}
function tone(rate = 48000, frames = 8192, amplitude = 0.01, frequency = 3000) {
  return Float32Array.from(
    { length: frames },
    (_, i) => amplitude * Math.sin((2 * Math.PI * frequency * i) / rate),
  );
}
const max = (a: Uint8Array) => a.indexOf(Math.max(...a));

test("analysis follows consumed PCM, shares readers, and obeys live gain/mute and owner retirement", () => {
  const f = fixture(),
    release = bindAudioHost(f.host);
  try {
    expect(hasAnalysers()).toBe(true);
    expect(
      requireFixture(readWaveData(), "analysis.test.ts:55: expected readWaveData()").every(
        (x) => x === 128,
      ),
    ).toBe(true);
    const p = f.host.createPlayer();
    p.play(48000, [tone()]);
    f.advance(0.01);
    expect(
      requireFixture(
        readFrequencyData(),
        "analysis.test.ts:59: expected readFrequencyData()",
      ).every((x) => x === 0),
    ).toBe(true); // Queued is not yet consumed.
    f.consume(4096);
    f.advance(4096 / 48000);
    const frequencies = requireFixture(
      readFrequencyData(),
      "analysis.test.ts:62: expected readFrequencyData()",
    );
    expect(frequencies.length).toBe(64);
    expect(max(frequencies)).toBe(8);
    expect(frequencies[8]).toBeGreaterThan(100);
    expect(readFrequencyData()).toEqual(frequencies); // Repeated readers do not smooth twice.
    const wave = requireFixture(readWaveData(), "analysis.test.ts:67: expected readWaveData()");
    expect(wave.length).toBe(2048);
    expect(wave.some((x) => x !== 128)).toBe(true);
    wave.fill(0);
    expect(requireFixture(readWaveData(), "analysis.test.ts:71: expected readWaveData()")[0]).toBe(
      128,
    ); // Caller cannot mutate cache.
    f.host.setGain(0);
    expect(
      requireFixture(readWaveData(), "analysis.test.ts:73: expected readWaveData()").every(
        (x) => x === 128,
      ),
    ).toBe(true);
    f.host.setGain(0.5);
    expect(
      requireFixture(readWaveData(), "analysis.test.ts:75: expected readWaveData()").some(
        (x) => x !== 128,
      ),
    ).toBe(true);
    p.close();
    expect(
      requireFixture(
        readFrequencyData(),
        "analysis.test.ts:77: expected readFrequencyData()",
      ).every((x) => x === 0),
    ).toBe(true);
    expect(
      requireFixture(readWaveData(), "analysis.test.ts:78: expected readWaveData()").every(
        (x) => x === 128,
      ),
    ).toBe(true);
    f.host.dispose();
    expect(hasAnalysers()).toBe(false);
    expect(readWaveData()).toBeNull();
  } finally {
    release();
    f.host.dispose();
  }
});

test("stereo cancellation, independent stream mixing, and sample-rate normalization", () => {
  const f = fixture();
  try {
    const a = f.host.createPlayer(),
      b = f.host.createPlayer();
    const positive = tone(44100, 8192, 0.3);
    a.play(44100, [positive, positive.map((x) => -x)]);
    requireFixture(
      f.streams.get(a.owner.handle),
      "analysis.test.ts:95: expected f.streams.get(a.owner.handle)",
    ).bytes = 4096 * 8;
    f.advance(0.1);
    expect(
      requireFixture(f.host.analysis, "analysis.test.ts:97: expected f.host.analysis")
        .wave()
        .every((x) => x === 128),
    ).toBe(true);
    b.play(48000, [tone()]);
    requireFixture(
      f.streams.get(b.owner.handle),
      "analysis.test.ts:99: expected f.streams.get(b.owner.handle)",
    ).bytes = 4096 * 4;
    f.advance(0.01);
    expect(
      max(
        requireFixture(
          f.host.analysis,
          "analysis.test.ts:101: expected f.host.analysis",
        ).frequency(),
      ),
    ).toBe(8);
    a.close();
    b.close();
    const c = f.host.createPlayer();
    c.play(44100, [tone(44100)]);
    requireFixture(
      f.streams.get(c.owner.handle),
      "analysis.test.ts:106: expected f.streams.get(c.owner.handle)",
    ).bytes = 4096 * 4;
    f.advance(0.01);
    expect(
      max(
        requireFixture(
          f.host.analysis,
          "analysis.test.ts:108: expected f.host.analysis",
        ).frequency(),
      ),
    ).toBe(8);
  } finally {
    f.host.dispose();
  }
});

test("drained streams decay to silence; format changes and new owners cannot expose old samples", () => {
  const f = fixture();
  try {
    const p = f.host.createPlayer();
    p.play(48000, [tone(48000, 4096, 0.5)]);
    f.consume(4096);
    f.advance(4096 / 48000);
    expect(
      requireFixture(f.host.analysis, "analysis.test.ts:121: expected f.host.analysis")
        .wave()
        .some((x) => x !== 128),
    ).toBe(true);
    f.advance(1);
    expect(
      requireFixture(f.host.analysis, "analysis.test.ts:123: expected f.host.analysis")
        .wave()
        .every((x) => x === 128),
    ).toBe(true);
    p.play(8000, [new Float32Array(800)]);
    f.consume(800);
    f.advance(0.1);
    expect(
      requireFixture(f.host.analysis, "analysis.test.ts:127: expected f.host.analysis")
        .wave()
        .every((x) => x === 128),
    ).toBe(true);
    p.close();
    const q = f.host.createPlayer();
    q.play(48000, [new Float32Array(4096)]);
    f.consume(4096);
    f.advance(0.1);
    expect(
      requireFixture(f.host.analysis, "analysis.test.ts:133: expected f.host.analysis")
        .wave()
        .every((x) => x === 128),
    ).toBe(true);
  } finally {
    f.host.dispose();
  }
});

test("history wraps while preserving consumed samples behind a full queue", () => {
  const f = fixture();
  try {
    const player = f.host.createPlayer();
    player.play(48000, [new Float32Array(96000).fill(0.25)]);
    for (let i = 0; i < 30; i++) {
      f.consume(4800);
      f.advance(0.1);
      player.play(48000, [new Float32Array(4800).fill(0.25)]);
      expect(
        requireFixture(f.host.analysis, "analysis.test.ts:148: expected f.host.analysis")
          .wave()
          .every((v) => v === 160),
      ).toBe(true);
    }
  } finally {
    f.host.dispose();
  }
});

test("a failed driver read stays visible to every reader in the same interval", async () => {
  const { nativeAudioAnalysis } = await import("./analysis.ts");
  const failure = new Error("device gone");
  const reader = nativeAudioAnalysis(
    () => {
      throw failure;
    },
    () => 1,
  );
  expect(() => reader.frequency()).toThrow(failure);
  expect(() => reader.wave()).toThrow(failure);
});
