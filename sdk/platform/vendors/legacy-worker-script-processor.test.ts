import { expect, test } from "bun:test";

import { createLegacyScriptProcessor } from "./legacy-worker-script-processor.ts";

test("the worker audio clock sends generated planar PCM and stops", async () => {
  const frames: number[][] = [];
  const driver = createLegacyScriptProcessor({
    sampleRate: 44100,
    bufferSize: 16,
    outputChannels: 2,
    onFrame: (channels) => frames.push(channels.map((channel) => channel[0]!)),
    onError: (error) => {
      throw error;
    },
  });
  driver.node.onaudioprocess = ({ outputBuffer, playbackTime }) => {
    expect(outputBuffer.numberOfChannels).toBe(2);
    expect(outputBuffer.length).toBe(16);
    expect(outputBuffer.sampleRate).toBe(44100);
    expect(playbackTime).toBe(0);
    outputBuffer.getChannelData(0)[0] = 0.25;
    outputBuffer.getChannelData(1)[0] = -0.5;
  };
  try {
    for (let i = 0; i < 20 && frames.length === 0; i++) await Bun.sleep(5);
    expect(frames[0]).toEqual([0.25, -0.5]);
  } finally {
    driver.stop();
  }
  const count = frames.length;
  await Bun.sleep(12);
  expect(frames.length).toBe(count);
});

test("Executor silence policy drops quiet buffers and reports callback failures", async () => {
  const frames: number[] = [];
  const errors: unknown[] = [];
  const driver = createLegacyScriptProcessor({
    sampleRate: 44100,
    bufferSize: 16,
    outputChannels: 1,
    dropSilent: true,
    onFrame: (channels) => frames.push(channels[0]![0]!),
    onError: (error) => errors.push(error),
  });
  let callbacks = 0;
  driver.node.onaudioprocess = ({ outputBuffer }) => {
    callbacks++;
    if (callbacks === 2) outputBuffer.getChannelData(0)[0] = 0.5;
    if (callbacks === 3) throw new Error("audio failed");
  };
  try {
    for (let i = 0; i < 20 && errors.length === 0; i++) await Bun.sleep(5);
    expect(frames).toEqual([0.5]);
    expect(errors).toHaveLength(1);
    expect((errors[0] as Error).message).toBe("audio failed");
  } finally {
    driver.stop();
  }
});
