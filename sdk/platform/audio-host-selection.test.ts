import { expect, test } from "bun:test";
import { required } from "../std/testing/required.ts";
import {
  bindAudioHost,
  NoSoundOutputError,
  SoundQueueFullError,
  type AudioHost,
  type PcmClip,
  type PcmOutput,
} from "./audio-host.ts";
import {
  audioNow,
  audioSampleRate,
  audioState,
  bindAudioGraphHost,
  createMixBus,
  createDacToneBus,
  createPcmPlayer,
  createPcmStream,
  ensureAudio,
  playSystemTone,
  readFrequencyData,
  setMasterGainValue,
  type AudioGraphHost,
} from "./audio.ts";

function graphFixture() {
  const gain: number[] = [];
  const clips: PcmClip[] = [];
  let ensured = 0,
    created = 0,
    played = 0,
    closed = 0;
  const player: PcmOutput = {
    play() {
      played++;
    },
    close() {
      closed++;
    },
  };
  const host: AudioGraphHost = {
    ensure() {
      ensured++;
    },
    setGain(value) {
      gain.push(value);
    },
    state: () => "suspended",
    prime: () => true,
    resume: async () => {},
    hasAnalysers: () => true,
    frequency: () => Uint8Array.of(1),
    wave: () => Uint8Array.of(2),
    now: () => 3,
    sampleRate: () => 44100,
    outputLatency: () => 0.02,
    workletLatency: () => 0.03,
    playPcm: (clip) => {
      clips.push(clip);
    },
    createPlayer: () => {
      created++;
      return player;
    },
    createStream: () => {
      created++;
      return player;
    },
    playEncoded: () => Promise.reject(new Error("not used")),
    createMixBus: () => {
      throw new Error("not used");
    },
    createDacToneBus: () => {
      throw new Error("not used");
    },
    loadSharedWorkletModule: async () => {},
  };
  return {
    host,
    gain,
    clips,
    player,
    ensured: () => ensured,
    created: () => created,
    played: () => played,
    closed: () => closed,
  };
}

test("native output keeps precedence over a bound graph and receives remembered master gain", () => {
  const graph = graphFixture();
  const nativeGain: number[] = [];
  const nativeClips: PcmClip[] = [];
  const played: number[] = [];
  const player: PcmOutput = {
    play(rate) {
      played.push(rate);
      if (rate === 1) throw new NoSoundOutputError();
      if (rate === 2) throw new Error("PCM output closed");
      if (rate === 3) throw new SoundQueueFullError();
      if (rate === 4) throw new RangeError("Invalid PCM format");
    },
    close() {},
  };
  let ensured = 0;
  const native: AudioHost = {
    ensure() {
      ensured++;
    },
    setGain: (value) => {
      nativeGain.push(value);
    },
    playPcm: (clip) => {
      nativeClips.push(clip);
    },
    createPlayer: () => player,
    whenOutput: () => () => {},
    state: "running",
    time: 7,
    sampleRate: 48000,
    analysis: { frequency: () => Uint8Array.of(9), wave: () => Uint8Array.of(8) },
  };
  setMasterGainValue(0.3);
  const releaseGraph = bindAudioGraphHost(graph.host);
  ensureAudio();
  expect(graph.gain).toEqual([0.3]);
  expect(graph.ensured()).toBe(1);
  const releaseNative = bindAudioHost(native);
  try {
    ensureAudio();
    expect(ensured).toBe(1);
    expect(nativeGain).toEqual([0.3]);
    expect(graph.ensured()).toBe(1);
    expect(audioNow()).toBe(7);
    expect(audioSampleRate()).toBe(48000);
    expect(audioState()).toBe("running");
    expect(readFrequencyData()).toEqual(Uint8Array.of(9));
    for (const output of [createPcmPlayer(), createPcmStream()]) {
      output.play(48000, []);
      // A block that nothing can play or hold is dropped; a wrong call is not.
      output.play(1, []);
      output.play(3, []);
      expect(() => {
        output.play(2, []);
      }).toThrow("closed");
      expect(() => {
        output.play(4, []);
      }).toThrow("format");
    }
    expect(played).toEqual([48000, 1, 3, 2, 4, 48000, 1, 3, 2, 4]);
    playSystemTone({ frequency: 440, duration: 0.01, volume: 0.2, waveform: "sine", decay: 0 });
    expect(nativeClips).toHaveLength(1);
    const nativeClip = required(nativeClips[0], "native audio clip");
    expect(nativeClip.sampleRate).toBe(48000);
    expect(nativeClip.data.some((value) => value !== 0)).toBe(true);
    expect(graph.clips).toHaveLength(0);
    setMasterGainValue(0.6);
    expect(nativeGain.at(-1)).toBe(0.6);
    expect(graph.gain.at(-1)).toBe(0.6);
  } finally {
    releaseNative();
    releaseGraph();
    setMasterGainValue(1);
  }
});

test("graph capability is explicit and an old receipt cannot release a later binding", () => {
  expect(() => {
    ensureAudio();
  }).toThrow("Audio graph host is not bound");
  const dormant = createPcmPlayer();
  expect(() => {
    dormant.play(48000, [new Float32Array(1)]);
  }).toThrow("Audio graph host is not bound");
  dormant.close();
  const graph = graphFixture();
  const first = bindAudioGraphHost(graph.host);
  expect(() => bindAudioGraphHost(graph.host)).toThrow("already bound");
  first();
  const second = bindAudioGraphHost(graph.host);
  try {
    first();
    const output = createPcmPlayer();
    output.play(48000, [new Float32Array(1)]);
    expect(graph.played()).toBe(1);
    output.close();
    expect(audioNow()).toBe(3);
  } finally {
    second();
  }
  expect(audioState()).toBeNull();
  expect(() => {
    ensureAudio();
  }).toThrow("Audio graph host is not bound");
});

test("a dormant PCM player acquires no graph and closing it cannot resurrect playback", () => {
  const dormant = createPcmPlayer();
  dormant.close();
  const graph = graphFixture();
  const release = bindAudioGraphHost(graph.host);
  try {
    expect(() => {
      dormant.play(48000, [new Float32Array(1)]);
    }).toThrow("closed");
    expect(graph.created()).toBe(0);
    const live = createPcmPlayer();
    expect(graph.created()).toBe(0);
    live.play(48000, [new Float32Array(1)]);
    live.play(48000, [new Float32Array(1)]);
    expect(graph.created()).toBe(1);
    expect(graph.played()).toBe(2);
    live.close();
    live.close();
    expect(graph.closed()).toBe(1);
    expect(() => {
      live.play(48000, [new Float32Array(1)]);
    }).toThrow("closed");
  } finally {
    release();
  }
});

test("a browser PCM stream closes lazily and can reopen only on a later explicit play", () => {
  const stream = createPcmStream();
  stream.close();
  const graph = graphFixture();
  const release = bindAudioGraphHost(graph.host);
  try {
    expect(graph.created()).toBe(0);
    expect(graph.played()).toBe(0);
    stream.play(48000, [new Float32Array(1)]);
    expect(graph.created()).toBe(1);
    expect(graph.played()).toBe(1);
    stream.close();
    stream.close();
    expect(graph.closed()).toBe(1);
    stream.play(48000, [new Float32Array(1)]);
    expect(graph.created()).toBe(1);
    expect(graph.played()).toBe(2);
    stream.close();
    expect(graph.closed()).toBe(2);
  } finally {
    release();
  }
});

test("dormant mix and DAC buses preserve query and reset semantics without acquiring a graph", () => {
  const mix = createMixBus(),
    dac = createDacToneBus();
  expect(dac.now()).toBeNull();
  expect(dac.dropFuture()).toEqual({ dropped: 0, total: 0, keepEndSeconds: 0 });
  dac.setTone(440, 0);
  mix.destroy();
  dac.destroy();
  expect(() => mix.now()).toThrow("Audio graph host is not bound");
  expect(() => dac.prime()).toThrow("Audio graph host is not bound");
  const fixture = graphFixture();
  let mixCreated = 0,
    dacCreated = 0,
    mixDestroyed = 0,
    dacDestroyed = 0;
  fixture.host.createMixBus = () => {
    mixCreated++;
    return {
      now: () => 3,
      scheduleMultiChannel: () => 0.1,
      destroy() {
        mixDestroyed++;
      },
    };
  };
  fixture.host.createDacToneBus = () => {
    dacCreated++;
    return {
      now: () => 3,
      prime: () => 3,
      scheduleStereo: () => 0.1,
      dropFuture: () => ({ dropped: 1, total: 1, keepEndSeconds: 3 }),
      setTone() {},
      destroy() {
        dacDestroyed++;
      },
    };
  };
  const release = bindAudioGraphHost(fixture.host);
  try {
    expect(dac.now()).toBe(3);
    expect(dac.dropFuture()).toEqual({ dropped: 0, total: 0, keepEndSeconds: 3 });
    expect(dacCreated).toBe(0);
    expect(mix.now()).toBe(3);
    expect(dac.prime()).toBe(3);
    mix.destroy();
    dac.destroy();
    expect(mix.now()).toBe(3);
    expect(dac.prime()).toBe(3);
    expect([mixCreated, dacCreated, mixDestroyed, dacDestroyed]).toEqual([1, 1, 1, 1]);
  } finally {
    release();
  }
});
