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

    // Simulate the follow-up pump from a prior block (schedulePump(0)) while
    // still waiting on the worker — must not enqueue a second pull.
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(requests().length).toBe(1);

    // Empty response path: no AudioContext, so schedule no-ops, but pending
    // clears and the deferred pump may ask again once.
    const before = requests().length;
    bridge.deliver("dac-send-data", [new Float32Array(64), new Float32Array(64)]);
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(requests().length).toBe(before + 1);

    bridge.destroy();
  });

  test("dac-disable stops further pulls", async () => {
    const { bridge, requests } = harness();
    bridge.deliver("dac-enable", undefined);
    bridge.deliver("dac-disable", undefined);

    const n = requests().length;
    bridge.deliver("dac-send-data", [new Float32Array(32), new Float32Array(32)]);
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(requests().length).toBe(n);

    bridge.destroy();
  });
});
