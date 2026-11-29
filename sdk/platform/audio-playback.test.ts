import { requiredProperty as requiredFixtureProperty } from "../std/testing/required.ts";
import { required as requireFixture } from "../std/testing/required.ts";
import { expect, spyOn, test } from "bun:test";
import { playSystemTone, bindAudioGraphHost } from "./audio.ts";
import { bindWebAudioGraph, webAudioHost } from "./web-audio.ts";
import { createAudioSynthBus } from "./audio-synth.ts";
import { renderTone } from "./tone-renderer.ts";

test("browser effects schedule one complete buffer at the requested time, with no refill timers", () => {
  let now = 10;
  const scheduled: { at: number; data: Float32Array; end(): void }[] = [];
  let disconnected = 0,
    resumed = 0;
  const master = { gain: { value: 1 } } as GainNode;
  const context = {
    sampleRate: 48000,
    get currentTime() {
      return now;
    },
    state: "suspended",
    resume() {
      resumed++;
      return Promise.resolve();
    },
    createBuffer(channels: number, frames: number, rate: number) {
      expect(channels).toBe(1);
      expect(rate).toBe(48000);
      const data = new Float32Array(frames);
      return {
        data,
        copyToChannel(samples: Float32Array) {
          data.set(samples);
        },
      };
    },
    createBufferSource() {
      return {
        buffer: null as { data: Float32Array } | null,
        onended: null as (() => void) | null,
        connect(destination: GainNode) {
          expect(destination).toBe(master);
        },
        disconnect() {
          disconnected++;
        },
        start(at: number) {
          scheduled.push({
            at,
            data: requireFixture(this.buffer, "audio-playback.test.ts:44: expected this.buffer")
              .data,
            end: () => {
              requiredFixtureProperty(
                this,
                "onended",
                "Missing test capability: onended",
              ).onended();
            },
          });
        },
      };
    },
  };
  const release = bindWebAudioGraph(context as unknown as AudioContext, master);
  const releaseHost = bindAudioGraphHost(webAudioHost);
  const timer = spyOn(globalThis, "setTimeout");
  try {
    const options = {
      frequency: 440,
      duration: 0.7,
      decay: 0,
      volume: 0.2,
      waveform: "sine" as const,
    };
    playSystemTone({ ...options, at: 12, delay: 20 });
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0].at).toBe(12);
    expect(scheduled[0].data).toEqual(renderTone(options));
    expect(scheduled[0].data.length).toBe(33600);
    expect(resumed).toBe(1);
    // Even a suspended context receives the complete clip. The device owns
    // playback once resumed; ten seconds with no JS callback cannot starve it.
    now += 10;
    expect(scheduled).toHaveLength(1);
    expect(timer).not.toHaveBeenCalled();
    const bus = createAudioSynthBus();
    bus.playNoise(0.06, 3500, 0.14, "pink");
    bus.playSweep(360, 120, 0.15, "sawtooth", 0.1);
    bus.playTone(440, 0.06, "triangle", 0.12);
    expect(scheduled).toHaveLength(4);
    expect(scheduled.slice(1).map((s) => s.data.length)).toEqual([4081, 8640, 4081]);
    expect(scheduled.every((s) => s.data.some((x) => x !== 0))).toBe(true);
    expect(timer).not.toHaveBeenCalled();
    const resonant = {
      ...options,
      frequency: 1000,
      volume: 1,
      filter: { type: "lowpass" as const, frequency: 1000, q: 10 },
    };
    const raw = renderTone(resonant);
    expect(raw.some((x) => Math.abs(x) > 1)).toBe(true);
    playSystemTone(resonant);
    expect(scheduled[4].data).toEqual(raw.map((x) => Math.max(-1, Math.min(1, x))));
    expect(timer).not.toHaveBeenCalled();
    for (const source of scheduled) source.end();
    expect(disconnected).toBe(5);
  } finally {
    timer.mockRestore();
    releaseHost();
    release();
  }
});
