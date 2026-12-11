import { expect, test } from "bun:test";
import {
  bindFrameProfileSwitch,
  keepNewest,
  NATIVE_FRAME_SAMPLES_KEPT,
  nativeFrameProfile,
} from "./frame-profile.ts";
import { skiaFrameProfiler } from "../../renderer/skia-performance.ts";

test("a profile left on keeps only the newest samples, dropping the oldest in batches", () => {
  const kept = NATIVE_FRAME_SAMPLES_KEPT;
  const samples: number[] = [];
  let dropped = 0;
  for (let i = 0; i <= kept; i++) {
    samples.push(i);
    dropped += keepNewest(samples, kept);
  }
  expect(samples.length).toBe(kept * 0.9);
  expect(dropped).toBe(kept + 1 - kept * 0.9);
  // The newest survive, in order.
  expect(samples.at(-1)).toBe(kept);
  expect(samples[0]).toBe(kept + 1 - kept * 0.9);
  // Under the cap nothing is dropped.
  expect(keepNewest([1, 2, 3], 3)).toBe(0);
});

test("the profile follows the host's bound switch, never the host's environment", () => {
  const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process
    ?.env;
  if (env) env["YORE_NATIVE_FRAME_PROFILE"] = "1";
  let unbindLast = () => {};
  try {
    // Unbound, the environment variable alone does nothing.
    expect(nativeFrameProfile()).toBeNull();
    let on = false;
    const unbind = bindFrameProfileSwitch(() => on);
    expect(nativeFrameProfile()).toBeNull();
    // An off answer is decided again when a switch is bound.
    unbind();
    on = true;
    unbindLast = bindFrameProfileSwitch(() => on);
    expect(nativeFrameProfile()).not.toBeNull();
  } finally {
    unbindLast();
    skiaFrameProfiler.enabled = false;
    if (env) delete env["YORE_NATIVE_FRAME_PROFILE"];
  }
});
