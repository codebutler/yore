import { transform } from "../../../../vendor/sucrase/sucrase.mjs";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { required } from "../../../std/testing/required.ts";

interface Processor {
  readonly port: { onmessage: (event: { data: unknown }) => void };
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

function processor(sampleRate = 48000): Processor {
  let create: (() => Processor) | undefined;
  // This isolated scope supplies the AudioWorklet host ABI, without installing
  // audio globals in the test process or changing the production module.
  // The module marker carries no worklet behavior; this fixture supplies its own realm.
  const source = readFileSync(new URL("./pcm-worklet.ts", import.meta.url), "utf8").replace(
    /^export \{\};$/m,
    "",
  );
  const { code } = transform(source, {
    transforms: ["typescript"],
    disableESTransforms: true,
  });
  runInNewContext(code, {
    AudioWorkletProcessor: class {
      port = { onmessage: null };
    },
    registerProcessor(name: string, Constructor: new () => Processor) {
      expect(name).toBe("yore-guest-pcm");
      create = () => new Constructor();
    },
    sampleRate,
    ArrayBuffer,
    SharedArrayBuffer,
    Int16Array,
    console,
  });
  return required(create, "worklet registered its processor")();
}

function render(value: Processor, frames: number): number[][] {
  const outputs = [new Float32Array(frames), new Float32Array(frames)];
  expect(value.process([], [outputs])).toBe(true);
  return outputs.map((channel) => [...channel]);
}

test("guest PCM preserves stereo samples, mono duplication and queue exhaustion", () => {
  const value = processor();
  value.port.onmessage({
    data: {
      type: "pcm",
      channels: 2,
      buf: new Int16Array([16384, -16384, 8192, -8192]).buffer,
    },
  });
  value.port.onmessage({ data: { type: "pcm", channels: 1, buf: new Int16Array([4096]).buffer } });
  expect(render(value, 4)).toEqual([
    [0.5, 0.25, 0.125, 0],
    [-0.5, -0.25, 0.125, 0],
  ]);
});

test("guest PCM validates messages and flushes without retaining old samples", () => {
  const value = processor(24000);
  for (const data of [null, 42, {}, { type: "pcm", buf: "not bytes" }])
    value.port.onmessage({ data });
  expect(render(value, 1)).toEqual([[0], [0]]);
  value.port.onmessage({
    data: {
      type: "pcm",
      channels: 1,
      buf: new Int16Array([0, 8192, 16384, 24576]).buffer,
    },
  });
  expect(render(value, 2)).toEqual([
    [0, 0.5],
    [0, 0.5],
  ]);
  value.port.onmessage({ data: { type: "flush" } });
  expect(render(value, 1)).toEqual([[0], [0]]);
});

test("44100 input is resampled to the context rate", () => {
  const value = processor(88200);
  value.port.onmessage({
    data: { type: "pcm", channels: 1, rate: 44100, buf: new Int16Array([0, 16384]).buffer },
  });
  expect(render(value, 3)[0]).toEqual([0, 0.25, 0.5]);
});
