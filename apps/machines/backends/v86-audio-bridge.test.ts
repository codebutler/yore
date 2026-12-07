// v86-audio-bridge.test.ts — pump pacing for the SB16 pull model.
//
// The bridge must not flood dac-request-data while a prior pull is in flight:
// SB16 dma_autoinit reloads the same guest buffer and XP UI clicks repeat.
// Also covers the dac-enable → one request handshake without a real
// AudioContext (schedule is a no-op until ensureAudio unlocks).
//
// v86-audio-bridge.ts only ever talks to sdk/platform/audio.ts's
// `createDacToneBus()` seam now (the real Web Audio node graph lives behind
// it, #627 Phase 3) — this fake implements just enough of that contract
// (now()/scheduleStereo()) for the pacing logic under test; no
// AudioContext/GainNode faking needed.

import { afterEach, describe, expect, mock, test } from "bun:test";

let mockNow: number | null = null;
function fakeDacToneBus() {
  return {
    now: () => mockNow,
    prime: () => mockNow,
    scheduleStereo(
      left: Float32Array,
      _right: Float32Array,
      sampleRate: number,
      _atSeconds: number,
      _onEnded: () => void,
    ) {
      if (mockNow == null || !left.length) return 0;
      return left.length / sampleRate;
    },
    dropFuture: () => ({ dropped: 0, total: 0, keepEndSeconds: mockNow ?? 0 }),
    setTone: () => {},
    destroy: () => {},
  };
}

const registration1 = mock.module("../../../sdk/system/audio/device.ts", () => ({
  createDacToneBus: fakeDacToneBus,
}));
if (registration1) await registration1;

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
    mockNow = null;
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
    // With a live "AudioContext" clock, schedule actually runs; lead grows
    // and the next pull is deferred by chunk duration — not setTimeout(0)
    // every time.
    mockNow = 10;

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
    mockNow += frames / 22050 + 0.001;
    await new Promise<void>((r) => setTimeout(r, frames / 22.05 + 5));
    expect(requests().length).toBe(2);

    bridge.destroy();
  });
});
