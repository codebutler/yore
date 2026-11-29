import { fixturePromise } from "../std/testing/promise.ts";
import { rejects } from "node:assert/strict";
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

test("unbound audio assets refuse explicitly without selecting fetch", async () => {
  await rejects(readAudioAsset("data:,available-to-fetch"), /unavailable: audio asset reader/);
});

test("releasing a reader leaves its accepted read intact and does not revoke a replacement", async () => {
  let complete!: (bytes: Uint8Array) => void;
  const release = bindAudioAssets(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  expect(() => bindAudioAssets(() => fixturePromise(() => new Uint8Array()))).toThrow(
    "already bound",
  );
  const accepted = readAudioAsset("data:,old");
  release();
  const releaseNext = bindAudioAssets(() => fixturePromise(() => new Uint8Array([2])));
  release();
  try {
    complete(new Uint8Array([1]));
    expect([...new Uint8Array(await accepted)]).toEqual([1]);
    expect([...new Uint8Array(await readAudioAsset("data:,new"))]).toEqual([2]);
  } finally {
    releaseNext();
  }
});

test("an old release cannot clear a new binding of the same reader function", async () => {
  const sharedReader = () => fixturePromise(() => new Uint8Array([7]));
  const release = bindAudioAssets(sharedReader);
  release();
  const releaseNext = bindAudioAssets(sharedReader);
  release();
  try {
    expect([...new Uint8Array(await readAudioAsset("data:,same-reader"))]).toEqual([7]);
  } finally {
    releaseNext();
  }
  await rejects(readAudioAsset("data:,released"), /unavailable: audio asset reader/);
});
