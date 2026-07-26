// v86-audio-bridge.test.ts — pump pacing for the SB16 pull model.
//
// The bridge must not flood dac-request-data while a prior pull is in flight:
// SB16 dma_autoinit reloads the same guest buffer and XP UI clicks repeat.
// Also covers the dac-enable → one request handshake without a real
// AudioContext (schedule is a no-op until ensureAudio unlocks).

import { afterEach, describe, expect, mock, test } from "bun:test";

const audioMock = {
  ensureAudio: () => {},
  getAudioCtx: (): AudioContext | null => null,
  getMasterGain: (): GainNode | null => null,
};

mock.module("../../../audio.ts", () => audioMock);

const { createAudioBridge } = await import("./v86-audio-bridge.ts");

function harness() {
  const sent: Array<{ type: string; ev: string }> = [];
  const bridge = createAudioBridge({
    postMessage(msg: unknown) {
      const m = msg as { type: string; ev: string };
      sent.push({ type: m.type, ev: m.ev });
    },
  });
  const requests = () => sent.filter((m) => m.ev === "dac-request-data");
  return { bridge, sent, requests };
}

describe("v86-audio-bridge DMA pump", () => {
  afterEach(() => {
    audioMock.getAudioCtx = () => null;
    audioMock.getMasterGain = () => null;
  });

  test("dac-enable issues one dac-request-data (handshake init aside)", () => {
    const { bridge, sent, requests } = harness();
    expect(sent.some((m) => m.ev === "speaker-has-initialized")).toBe(true);

    bridge.deliver("dac-enable", undefined);
    expect(requests().length).toBe(1);

    bridge.destroy();
  });

  test("only one in-flight request until dac-send-data clears it", async () => {
    const { bridge, requests } = harness();
    bridge.deliver("dac-enable", undefined);
    expect(requests().length).toBe(1);

    // Follow-up pumps while still waiting on the worker must not enqueue more.
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(requests().length).toBe(1);

    // No AudioContext: schedule no-ops; pending clears and a paced retry asks
    // again once (pre-gesture path uses ≥8ms, not a microtask flood).
    const before = requests().length;
    bridge.deliver("dac-send-data", [new Float32Array(64), new Float32Array(64)]);
    await new Promise<void>((r) => setTimeout(r, 20));
    expect(requests().length).toBe(before + 1);
    expect(bridge.stats.dacRequests).toBe(before + 1);

    bridge.destroy();
  });

  test("dac-disable stops further pulls", async () => {
    const { bridge, requests } = harness();
    bridge.deliver("dac-enable", undefined);
    bridge.deliver("dac-disable", undefined);

    const n = requests().length;
    bridge.deliver("dac-send-data", [new Float32Array(32), new Float32Array(32)]);
    await new Promise<void>((r) => setTimeout(r, 20));
    expect(requests().length).toBe(n);

    bridge.destroy();
  });

  test("realtime pacing does not microtask-flood after each block", async () => {
    // With a mock AudioContext, schedule actually runs; lead grows and the
    // next pull is deferred by chunk duration — not setTimeout(0) every time.
    let now = 10;
    const master = {
      connect() {
        return master;
      },
      disconnect() {},
    };
    const ctx = {
      get currentTime() {
        return now;
      },
      createGain: () => ({
        connect() {
          return this;
        },
        disconnect() {},
        gain: { value: 1 },
      }),
      createBuffer: (_ch: number, len: number, rate: number) => ({
        duration: len / rate,
        copyToChannel() {},
      }),
      createBufferSource: () => {
        const src = {
          buffer: null as unknown,
          connect() {
            return src;
          },
          disconnect() {},
          start() {},
          stop() {},
          addEventListener() {},
        };
        return src;
      },
    };
    audioMock.getAudioCtx = () => ctx as unknown as AudioContext;
    audioMock.getMasterGain = () => master as unknown as GainNode;

    const { bridge, requests } = harness();
    bridge.deliver("dac-tell-sampling-rate", 22050);
    bridge.deliver("dac-enable", undefined);
    expect(requests().length).toBe(1);

    // One DMA block (~11.6ms at 22kHz/256). Lead becomes healthy enough that
    // the follow-up is paced — a 0ms turn must not issue another request.
    const frames = 256;
    bridge.deliver("dac-send-data", [new Float32Array(frames), new Float32Array(frames)]);
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(requests().length).toBe(1);

    // Advance wall clock past the paced delay; exactly one more pull.
    now += frames / 22050 + 0.001;
    await new Promise<void>((r) => setTimeout(r, frames / 22.05 + 5));
    expect(requests().length).toBe(2);

    bridge.destroy();
  });
});
