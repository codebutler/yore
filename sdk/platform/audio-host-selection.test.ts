import { expect, test } from "bun:test";
import { bindAudioHost, type AudioHost, type PcmClip, type PcmOutput } from "./audio-host.ts";
import {
  audioNow,
  audioSampleRate,
  audioState,
  bindAudioGraphHost,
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
  let ensured = 0;
  const player: PcmOutput = { play() {}, close() {} };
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
    createPlayer: () => player,
    createStream: () => player,
    playEncoded: async () => {
      throw new Error("not used");
    },
    createMixBus: () => {
      throw new Error("not used");
    },
    createDacToneBus: () => {
      throw new Error("not used");
    },
    loadSharedWorkletModule: async () => {},
  };
  return { host, gain, clips, player, ensured: () => ensured };
}

test("native output keeps precedence over a bound graph and receives remembered master gain", () => {
  const graph = graphFixture();
  const nativeGain: number[] = [];
  const nativeClips: PcmClip[] = [];
  const player: PcmOutput = { play() {}, close() {} };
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
    expect(createPcmPlayer()).toBe(player);
    expect(createPcmStream()).toBe(player);
    playSystemTone({ frequency: 440, duration: 0.01, volume: 0.2, waveform: "sine", decay: 0 });
    expect(nativeClips).toHaveLength(1);
    expect(nativeClips[0]!.sampleRate).toBe(48000);
    expect(nativeClips[0]!.data.some((value) => value !== 0)).toBe(true);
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
  expect(() => ensureAudio()).toThrow("Audio graph host is not bound");
  expect(() => createPcmPlayer()).toThrow("Audio graph host is not bound");
  const graph = graphFixture();
  const first = bindAudioGraphHost(graph.host);
  expect(() => bindAudioGraphHost(graph.host)).toThrow("already bound");
  first();
  const second = bindAudioGraphHost(graph.host);
  try {
    first();
    expect(createPcmPlayer()).toBe(graph.player);
    expect(audioNow()).toBe(3);
  } finally {
    second();
  }
  expect(audioState()).toBeNull();
  expect(() => ensureAudio()).toThrow("Audio graph host is not bound");
});
