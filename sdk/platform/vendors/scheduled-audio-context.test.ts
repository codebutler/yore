import { expect, test } from "bun:test";
import { createScheduledAudioContextClass } from "./scheduled-audio-context.ts";

test("started buffers leave as PCM, scaled by the gains on their way out", async () => {
  const out: { rate: number; channels: Float32Array[] }[] = [];
  const Context = createScheduledAudioContextClass({
    onPcm: (rate, channels) => out.push({ rate, channels }),
  });
  const context = new Context();
  const master = context.createGain();
  master.gain.value = 0.5;
  master.connect(context.destination);
  const buffer = context.createBuffer(2, 4, 22050);
  buffer.getChannelData(0).set([1, 1, 1, 1]);
  buffer.getChannelData(1).set([-1, -1, -1, -1]);
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(master);
  let ended = false;
  source.onended = () => (ended = true);
  source.start(context.currentTime, 2 / 22050);
  expect(out).toHaveLength(1);
  expect(out[0]!.rate).toBe(22050);
  expect([...out[0]!.channels[0]!]).toEqual([0.5, 0.5]);
  expect([...out[0]!.channels[1]!]).toEqual([-0.5, -0.5]);
  // The original buffer is untouched (the guest may reuse it).
  expect(buffer.getChannelData(0)[0]).toBe(1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(ended).toBe(true);
});

test("a source connected nowhere still plays its length, silently", () => {
  const out: Float32Array[][] = [];
  const Context = createScheduledAudioContextClass({
    onPcm: (_rate, channels) => out.push(channels),
  });
  const context = new Context();
  const source = context.createBufferSource();
  source.buffer = context.createBuffer(1, 8, 44100);
  source.buffer.getChannelData(0).fill(1);
  source.start();
  expect(out[0]![0]!.length).toBe(8);
  expect(out[0]![0]!.every((sample) => sample === 0)).toBe(true);
});
