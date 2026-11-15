import { rejects } from "node:assert/strict";
import { fixturePromise } from "../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { bindRuntimeBundles, loadRuntimeBundle } from "./runtime-bundle.ts";

test("runtime bundles require a host and do not share results across host lifetimes", async () => {
  await rejects(loadRuntimeBundle("same.js"), /unavailable/);
  const calls: string[] = [];
  const load = (url: string) => {
    return fixturePromise(() => {
      calls.push(url);
    });
  };
  const release = bindRuntimeBundles(load);
  try {
    await loadRuntimeBundle("same.js");
    expect(() => bindRuntimeBundles(load)).toThrow("already bound");
  } finally {
    release();
  }
  const releaseAgain = bindRuntimeBundles(load);
  try {
    release();
    await loadRuntimeBundle("same.js");
    expect(calls).toEqual(["same.js", "same.js"]);
  } finally {
    releaseAgain();
  }
  await rejects(loadRuntimeBundle("same.js"), /unavailable/);
});
