import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { renderTone } from "../../tone-renderer.ts";
import { NoSoundOutputError, SoundQueueFullError } from "../../audio-host.ts";
import { createAudioOutput, type AudioDriver } from "./output.ts";

function fixture() {
  let next = 0;
  const streams = new Map<number, { gain: number; data: Float32Array[]; queued: number }>();
  const driver: AudioDriver = {
    ensure() {},
    renew() {},
    open() {
      const id = ++next;
      streams.set(id, { gain: 1, data: [], queued: 0 });
      return id;
    },
    format() {},
    put(id, data) {
      const stream = requireFixture(streams.get(id), "output.test.ts:17: expected streams.get(id)");
      stream.data.push(data.slice());
      stream.queued += data.byteLength;
    },
    queued(id) {
      return requireFixture(streams.get(id), "output.test.ts:22: expected streams.get(id)").queued;
    },
    gain(id, value) {
      requireFixture(streams.get(id), "output.test.ts:25: expected streams.get(id)").gain = value;
    },
    readGain(id) {
      return requireFixture(streams.get(id), "output.test.ts:28: expected streams.get(id)").gain;
    },
    flush() {},
    close(id) {
      streams.delete(id);
    },
    dispose() {
      expect(streams.size).toBe(0);
    },
  };
  return { driver, streams, host: createAudioOutput(driver, () => 0) };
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
  expect(() => {
    a.play(48000, [new Float32Array([1])]);
  }).toThrow("closed");
  host.dispose();
  host.dispose();
  expect(host.resources).toBe(0);
  expect(() => {
    b.play(48000, [new Float32Array([1])]);
  }).toThrow("disposed");
});

test("PCM bounds, malformed samples and queued format changes fail explicitly without additional native allocation", () => {
  const { host, streams } = fixture();
  const p = host.createPlayer();
  expect(() => {
    p.play(NaN, [new Float32Array([1])]);
  }).toThrow();
  expect(() => {
    p.play(48000, [new Float32Array([NaN])]);
  }).toThrow();
  expect(() => {
    p.play(48000, [new Float32Array(2), new Float32Array(1)]);
  }).toThrow();
  expect(streams.size).toBe(0);
  p.play(8000, [new Float32Array(16000)]);
  expect(() => {
    p.play(8000, [new Float32Array(1)]);
  }).toThrow(SoundQueueFullError);
  expect(() => {
    p.play(16000, [new Float32Array(1)]);
  }).toThrow("Drain");
  [...streams.values()][0].queued = 0;
  p.play(16000, [new Float32Array([0.5])]);
  expect(streams.size).toBe(1);
  host.dispose();
});

test("finite PCM is queued completely, honors delay, overlaps, and retires on failure", () => {
  const { host, driver, streams } = fixture();
  host.playPcm({
    sampleRate: 48000,
    at: 0.02,
    data: renderTone({
      frequency: 440,
      duration: 0.1,
      volume: 0.2,
      waveform: "sine",
      decay: 0,
    }),
  });
  const first = [...streams.values()][0].data[0];
  expect(first.length).toBe(5760);
  expect(first.slice(0, 960).every((x) => x === 0)).toBe(true);
  expect(first.slice(960).some((x) => x !== 0)).toBe(true);
  host.playPcm({
    sampleRate: 48000,
    at: 0,
    data: renderTone({
      frequency: 880,
      duration: 0.1,
      volume: 0,
      waveform: "triangle",
      decay: 0.1,
    }),
  });
  expect([...streams.values()][1].data[0].every((x) => x === 0)).toBe(true);
  host.pump();
  expect([...streams.values()].every((s) => s.data.length === 1)).toBe(true);
  driver.put = () => {
    throw new Error("device write failed");
  };
  expect(() => {
    host.playPcm({ sampleRate: 48000, at: 0, data: first });
  }).toThrow("device write failed");
  expect(host.resources).toBe(2);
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
  const release = driver.close.bind(driver);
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
  expect(() => {
    host.dispose();
  }).toThrow(AggregateError);
  expect(streams.size).toBe(0);
  expect(host.resources).toBe(0);
});

test("system noise and every card effect reach native PCM with the shared samples and master gain", async () => {
  const { bindAudioHost } = await import("../../audio-host.ts");
  const { playSystemTone, setMasterGainValue } = await import("../../audio.ts");
  const { createAudioSynthBus } = await import("../../audio-synth.ts");
  const { host, streams } = fixture();
  const release = bindAudioHost(host);
  try {
    setMasterGainValue(0.4);
    playSystemTone({
      frequency: 7000,
      duration: 0.1,
      decay: 0.05,
      volume: 0.3,
      waveform: "noise",
      noise: "pink",
      at: host.time + 0.01,
      filter: { type: "bandpass", frequency: 3500, q: 1.2 },
    });
    const bus = createAudioSynthBus();
    bus.prime();
    bus.setGain(0.6);
    bus.playTone(440, 0.1, "sine", 0.2);
    bus.playNoise(0.1, 3500, 0.2, "pink");
    bus.playSweep(880, 220, 0.1, "triangle", 0.2);
    expect(streams.size).toBe(4);
    for (const stream of streams.values()) {
      expect(stream.gain).toBe(0.4);
      expect(stream.data[0].some((x) => x !== 0)).toBe(true);
      expect(stream.data[0].every(Number.isFinite)).toBe(true);
    }
    expect([...streams.values()][1].data[0]).toEqual(
      renderTone({
        frequency: 440,
        duration: 0.1,
        decay: 0.1,
        volume: 0.2,
        waveform: "sine",
        attack: 0.005,
        linearAttack: true,
      }).map((x) => x * 0.6),
    );
    const resonant = {
      frequency: 1000,
      duration: 0.1,
      volume: 1,
      waveform: "sine" as const,
      decay: 0,
      filter: { type: "lowpass" as const, frequency: 1000, q: 10 },
    };
    playSystemTone(resonant);
    expect([...streams.values()][4].gain).toBe(0.4);
    expect([...streams.values()][4].data[0]).toEqual(
      renderTone(resonant).map((x) => Math.max(-1, Math.min(1, x))),
    );
    setMasterGainValue(0);
    expect([...streams.values()].every((s) => s.gain === 0)).toBe(true);
  } finally {
    release();
    host.dispose();
    setMasterGainValue(1);
  }
});

test("finite PCM flushes once, drains, allows a device quantum and releases its owner", () => {
  const { driver, streams } = fixture();
  let time = 10,
    flushed = 0;
  driver.flush = () => {
    flushed++;
  };
  const host = createAudioOutput(driver, () => time);
  host.playPcm({
    sampleRate: 48000,
    at: 0,
    data: renderTone({
      frequency: 440,
      duration: 0.01,
      decay: 0,
      volume: 0.2,
      waveform: "sine",
    }),
  });
  expect(flushed).toBe(1);
  host.pump();
  expect(host.resources).toBe(1);
  for (const stream of streams.values()) stream.queued = 0;
  host.pump();
  time += 0.11;
  host.pump();
  expect(flushed).toBe(1);
  expect(host.resources).toBe(0);
  host.dispose();
});

test("long finite clips queue fully without relaxing streaming limits or losing early analysis", () => {
  const { host, streams } = fixture();
  const data = new Float32Array(48000 * 5).fill(0.1);
  host.playPcm({ sampleRate: 48000, at: 0, data });
  const stream = [...streams.values()][0];
  expect(stream.data).toHaveLength(1);
  expect(stream.data[0]).toEqual(data);
  stream.queued -= 8192 * 4;
  expect(host.analysis.wave().some((x) => x > 128)).toBe(true);
  host.pump();
  expect(stream.data).toHaveLength(1);
  const player = host.createPlayer();
  expect(() => {
    player.play(48000, [data]);
  }).toThrow("frame count");
  expect(() => {
    host.playPcm({ sampleRate: 48000, at: 26, data });
  }).toThrow("thirty seconds");
  host.dispose();
});

test("whenBusy hears the first player open, not later ones, and again after all close", () => {
  const { host } = fixture();
  let busy = 0;
  const unwatch = host.whenBusy(() => busy++);
  const a = host.createPlayer();
  const b = host.createPlayer();
  expect(busy).toBe(1);
  a.close();
  b.close();
  expect(host.resources).toBe(0);
  host.createPlayer().close();
  expect(busy).toBe(2);
  unwatch();
  host.createPlayer().close();
  expect(busy).toBe(2);
  host.dispose();
});

test("a computer without sound is asked anew after a while, and then heard", () => {
  const { driver, streams } = fixture();
  let time = 0;
  let there = false;
  let asked = 0;
  let renewed = 0;
  const open = driver.open.bind(driver);
  driver.renew = () => renewed++;
  driver.open = (rate, channels) => {
    asked++;
    if (!there) throw new NoSoundOutputError();
    return open(rate, channels);
  };
  const host = createAudioOutput(driver, () => time);
  const beep = () => {
    host.playPcm({ sampleRate: 48000, at: 0, data: new Float32Array([1]) });
  };
  expect(beep).toThrow(NoSoundOutputError);
  there = true;
  // The next sound at once gets the same answer, without asking.
  expect(beep).toThrow(NoSoundOutputError);
  expect([asked, renewed, host.resources]).toEqual([1, 0, 0]);
  time = 3;
  beep();
  expect([asked, renewed, streams.size]).toEqual([2, 1, 1]);
  host.dispose();
});

test("getting ready without a sound system is quiet; the sound itself says so", () => {
  const { driver } = fixture();
  driver.ensure = () => {
    throw new NoSoundOutputError();
  };
  const host = createAudioOutput(driver, () => 0);
  host.ensure();
  expect(host.state).toBe(null);
  expect(() => {
    host.playPcm({ sampleRate: 48000, at: 0, data: new Float32Array([1]) });
  }).toThrow(NoSoundOutputError);
  host.dispose();
});

/** A computer that has no output until it is given one. */
function silentComputer() {
  const { driver, streams } = fixture();
  const state = { time: 0, there: false, asked: [] as number[] };
  const open = driver.open.bind(driver);
  driver.open = (rate, channels) => {
    state.asked.push(state.time);
    if (!state.there) throw new NoSoundOutputError();
    return open(rate, channels);
  };
  const host = createAudioOutput(driver, () => state.time);
  const beep = () => {
    host.playPcm({ sampleRate: 48000, at: 0, data: new Float32Array([1]) });
  };
  return { state, streams, host, beep };
}

test("a game that goes on asking waits longer each time, one who presses Play does not", () => {
  const { state, host, beep } = silentComputer();
  for (; state.time <= 100; state.time++) expect(beep).toThrow(NoSoundOutputError);
  expect(state.asked).toEqual([0, 2, 6, 14, 30, 60, 90]);
  for (const time of [200, 202]) {
    state.time = time;
    expect(beep).toThrow(NoSoundOutputError);
  }
  expect(state.asked.slice(-2)).toEqual([200, 202]);
  host.dispose();
});

test("who waits for an output hears of it once, when the system tells", async () => {
  const { state, streams, host, beep } = silentComputer();
  let heard = 0;
  let gone = 0;
  expect(beep).toThrow(NoSoundOutputError);
  host.whenOutput(() => heard++);
  host.whenOutput(() => gone++)();
  state.there = true;
  host.lookAgain();
  await Bun.sleep(20);
  expect([heard, gone, streams.size]).toEqual([1, 0, 0]);
  beep();
  await Bun.sleep(0);
  expect(heard).toBe(1);
  host.dispose();
});

test("a timer that is early looks again, and one taken back late is not told", async () => {
  const { state, host, beep } = silentComputer();
  expect(beep).toThrow(NoSoundOutputError);
  state.there = true;
  state.time = 1.99;
  let heard = 0;
  host.whenOutput(() => heard++);
  const late = host.whenOutput(() => (heard += 10));
  await Bun.sleep(40);
  expect([heard, state.asked]).toEqual([0, [0]]);
  state.time = 2.01;
  beep();
  // The sound just found it; this one no longer waits.
  late();
  await Bun.sleep(0);
  expect(heard).toBe(1);
  host.dispose();
});

test("an early timer finds the output by itself", async () => {
  const { state, host, beep } = silentComputer();
  expect(beep).toThrow(NoSoundOutputError);
  state.there = true;
  state.time = 1.99;
  let heard = 0;
  host.whenOutput(() => heard++);
  await Bun.sleep(40);
  state.time = 2.01;
  await Bun.sleep(60);
  expect(heard).toBe(1);
  host.dispose();
});
