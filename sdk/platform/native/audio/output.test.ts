import { expect, test } from "bun:test";
import { createAudioOutput, type AudioDriver } from "./output.ts";

function fixture() {
  let next = 0;
  const streams = new Map<number, { gain: number; data: Float32Array[]; queued: number }>();
  const driver: AudioDriver = {
    ensure() {},
    open() {
      const id = ++next;
      streams.set(id, { gain: 1, data: [], queued: 0 });
      return id;
    },
    format() {},
    put(id, data) {
      const stream = streams.get(id)!;
      stream.data.push(data.slice());
      stream.queued += data.byteLength;
    },
    queued(id) {
      return streams.get(id)!.queued;
    },
    gain(id, value) {
      streams.get(id)!.gain = value;
    },
    readGain(id) {
      return streams.get(id)!.gain;
    },
    flush() {},
    close(id) {
      streams.delete(id);
    },
    dispose() {
      expect(streams.size).toBe(0);
    },
  };
  return { driver, streams, host: createAudioOutput(driver) };
}

test("native PCM owns independent streams, interleaves exact spans, changes queued gain and refuses stale writes", () => {
  const { host, streams } = fixture();
  host.setGain(0.3);
  const a = host.createPlayer(),
    b = host.createPlayer();
  a.play(48000, [
    new Float32Array([9, 0.25, -0.5, 9]).subarray(1, 3),
    new Float32Array([0.5, -0.25]),
  ]);
  b.play(44100, [new Float32Array([0.1])]);
  expect([...streams.values()][0].data[0]).toEqual(new Float32Array([0.25, 0.5, -0.5, -0.25]));
  host.setGain(0);
  expect([...streams.values()].map((s) => s.gain)).toEqual([0, 0]);
  expect([...streams.values()][0].data[0][0]).toBe(0.25);
  host.setGain(0.7);
  expect([...streams.values()].map((s) => s.gain)).toEqual([0.7, 0.7]);
  a.close();
  a.close();
  expect(streams.size).toBe(1);
  expect(() => a.play(48000, [new Float32Array([1])])).toThrow("closed");
  host.dispose();
  host.dispose();
  expect(host.resources).toBe(0);
  expect(() => b.play(48000, [new Float32Array([1])])).toThrow("disposed");
});

test("PCM bounds, malformed samples and queued format changes fail explicitly without additional native allocation", () => {
  const { host, streams } = fixture();
  const p = host.createPlayer();
  expect(() => p.play(NaN, [new Float32Array([1])])).toThrow();
  expect(() => p.play(48000, [new Float32Array([NaN])])).toThrow();
  expect(() => p.play(48000, [new Float32Array(2), new Float32Array(1)])).toThrow();
  expect(streams.size).toBe(0);
  p.play(8000, [new Float32Array(16000)]);
  expect(() => p.play(8000, [new Float32Array(1)])).toThrow("queue");
  expect(() => p.play(16000, [new Float32Array(1)])).toThrow("Drain");
  [...streams.values()][0].queued = 0;
  p.play(16000, [new Float32Array([0.5])]);
  expect(streams.size).toBe(1);
  host.dispose();
});

test("tone synthesis is chunk bounded, honors delay, overlaps, and retires on failure", () => {
  const { host, driver, streams } = fixture();
  host.tone({
    frequency: 440,
    duration: 0.1,
    volume: 0.2,
    waveform: "sine",
    delay: 0.02,
    decay: 0,
  });
  const first = [...streams.values()][0].data[0];
  expect(first.length).toBe(2048);
  expect(first.slice(0, 960).every((x) => x === 0)).toBe(true);
  expect(first.slice(960).some((x) => x !== 0)).toBe(true);
  host.tone({ frequency: 880, duration: 0.1, volume: 0, waveform: "triangle", decay: 0.1 });
  expect([...streams.values()][1].data[0].every((x) => x === 0)).toBe(true);
  driver.put = () => {
    throw new Error("device write failed");
  };
  expect(() => host.pump()).toThrow("device write failed");
  host.dispose();
  expect(host.resources).toBe(0);
});

test("partial acquisition and independent teardown preserve failure identity", () => {
  const { host, driver, streams } = fixture();
  const failure = new Error("gain failed");
  driver.gain = () => {
    throw failure;
  };
  const p = host.createPlayer();
  try {
    p.play(48000, [new Float32Array([1])]);
    throw new Error("expected failure");
  } catch (error) {
    expect(error).toBe(failure);
  }
  expect(streams.size).toBe(0);
  host.dispose();
});

test("audio acquisition preserves original and cleanup errors, and disposal attempts every owner", () => {
  const { host, driver, streams } = fixture();
  const original = new Error("gain unavailable"),
    cleanup = new Error("close failed");
  const release = driver.close;
  driver.gain = () => {
    throw original;
  };
  driver.close = (id) => {
    release(id);
    throw cleanup;
  };
  const p = host.createPlayer();
  try {
    p.play(48000, [new Float32Array([0])]);
    throw new Error("expected failure");
  } catch (error) {
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors).toEqual([original, cleanup]);
  }
  driver.gain = () => {};
  p.play(48000, [new Float32Array([0])]);
  const q = host.createPlayer();
  q.play(48000, [new Float32Array([0])]);
  expect(() => host.dispose()).toThrow(AggregateError);
  expect(streams.size).toBe(0);
  expect(host.resources).toBe(0);
});
