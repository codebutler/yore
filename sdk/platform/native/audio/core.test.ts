import { expect, test } from "bun:test";
import { createNativeAudioGraph, instantiateAudioTask } from "./core.ts";

test("the pinned audio core supplies real buffers, gain routing and render quanta", () => {
  const graph = createNativeAudioGraph(48000, 2);
  const buffer = graph.createBuffer(2, 128, 48000);
  const samples = Float32Array.of(0.25, -0.5, 0.75);
  buffer.copyToChannel(samples, 1, 3);
  expect(buffer.sampleRate).toBe(48000);
  expect(buffer.numberOfChannels).toBe(2);
  expect(buffer.getChannelData(1).slice(3, 6)).toEqual(samples);
  const gain = graph.createGain();
  gain.connect(graph.destination);
  gain.gain.value = 0.5;
  const quantum = graph._renderQuantum();
  expect(quantum.numberOfChannels).toBe(2);
  expect(quantum.length).toBe(128);
  expect(quantum.getChannelData(0).every((sample) => sample === 0)).toBe(true);
  gain.disconnect();
});

test("audio task loading preserves factory and task receivers, options and thrown identity", async () => {
  const options = { value: 42 };
  const failure = new Error("task failed");
  const task = {
    call() {
      return Promise.reject(failure);
    },
    snapshot() {
      return this;
    },
    dispose() {
      return Promise.resolve();
    },
  };
  const module = {
    create(received: unknown) {
      expect(this).toBe(module);
      expect(received).toBe(options);
      return task;
    },
  };
  const loaded = await instantiateAudioTask(module, options);
  expect(loaded).toBe(task);
  expect(loaded.snapshot()).toBe(task);
  expect(loaded.call("test", [])).rejects.toBe(failure);
  await Promise.resolve();
  expect(instantiateAudioTask({}, options)).rejects.toThrow("no factory");
  await Promise.resolve();
  expect(instantiateAudioTask({ create: () => ({ call: 1 }) }, options)).rejects.toThrow(
    "Invalid audio task",
  );
  await Promise.resolve();
});
