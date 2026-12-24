import { expect, test } from "bun:test";
import { decodeStreamedPcm } from "./streamed-pcm-bridge.ts";
import { createStreamedPcmBridge } from "./streamed-pcm-bridge.ts";
import { bindAudioHost, type AudioHost } from "./audio-host.ts";

test("decodes 8-bit stereo frames without dropping a channel", () => {
  const channels = decodeStreamedPcm(new Uint8Array([0, 128, 255, 64, 1]), 8, 2);
  expect(channels.map((samples) => Array.from(samples))).toEqual([
    [-1, 127 / 128],
    [0, -0.5],
  ]);
});

test("decodes signed 16-bit little-endian frames", () => {
  const channels = decodeStreamedPcm(new Uint8Array([0, 128, 255, 127]), 16, 1);
  expect(Array.from(channels[0])).toEqual([-1, 32767 / 32768]);
});

test("worker PCM reaches the bound native-style audio player", async () => {
  const received: Array<{ rate: number; samples: number[][] }> = [];
  let closed = false;
  const host: AudioHost = {
    ensure() {},
    setGain() {},
    playPcm() {},
    createPlayer: () => ({
      play(rate, channels) {
        received.push({ rate, samples: channels.map((channel) => Array.from(channel)) });
      },
      close() {
        closed = true;
      },
    }),
    whenOutput: () => () => {},
    state: "running",
    time: 0,
    sampleRate: 48000,
  };
  const unbind = bindAudioHost(host);
  const bridge = createStreamedPcmBridge();
  try {
    bridge.port.postMessage({ type: "open", freq: 22050, format: 16, channels: 1 });
    bridge.port.postMessage({ type: "pcm", bytes: new Uint8Array([0, 128, 0, 0]) });
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    expect(received).toEqual([{ rate: 22050, samples: [[-1, 0]] }]);
  } finally {
    bridge.stop();
    unbind();
  }
  expect(closed).toBe(true);
});
