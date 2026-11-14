import { fixturePromise } from "../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { bindAudioAssets, readAudioAsset } from "./audio-assets.ts";

test("selected audio asset reader retains Request identity and exact byte span", async () => {
  const request = new Request("https://example.invalid/sample", {
    headers: { "x-sample": "owned" },
  });
  const abort = new AbortController();
  const bytes = new Uint8Array([9, 1, 2, 8]);
  let calls = 0;
  const release = bindAudioAssets((input, signal) => {
    return fixturePromise(() => {
      calls++;
      expect(input).toBe(request);
      expect(signal).toBe(abort.signal);
      return bytes.subarray(1, 3);
    });
  });
  try {
    const result = await readAudioAsset(request, abort.signal);
    expect([...new Uint8Array(result)]).toEqual([1, 2]);
    bytes[1] = 7;
    expect(new Uint8Array(result)[0]).toBe(1);
    expect(calls).toBe(1);
  } finally {
    release();
  }
  const next = bindAudioAssets(() => fixturePromise(() => new Uint8Array([3])));
  release();
  try {
    expect([...new Uint8Array(await readAudioAsset("data:,test"))]).toEqual([3]);
  } finally {
    next();
  }
});
