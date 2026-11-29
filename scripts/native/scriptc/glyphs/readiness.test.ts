import { rejects } from "node:assert/strict";
import { promiseFrom } from "../../../../sdk/std/promise.ts";
import { expect, test } from "bun:test";
import { intersects, maskReady, waitForAssets } from "./readiness.ts";

test("parsed-only masks cannot satisfy paint readiness; offscreen assets are excluded", () => {
  const parsedOnly = { parsed: { width: 24, height: 24 }, mask: null };
  expect(maskReady(parsedOnly)).toBe(false);
  expect(maskReady(undefined)).toBe(false);
  expect(maskReady({ ...parsedOnly, mask: {} })).toBe(true);
  const viewport = { left: 10, top: 20, width: 100, height: 80 };
  expect(intersects({ left: 0, top: 0, right: 9, bottom: 100 }, viewport)).toBe(false);
  expect(intersects({ left: 11, top: 100, right: 30, bottom: 110 }, viewport)).toBe(false);
  expect(intersects({ left: 11, top: 90, right: 30, bottom: 110 }, viewport)).toBe(true);
});

test("asset wait requires a successful presentation after readiness and rechecks backing", async () => {
  let ticks = 0;
  let presentations = 100; // Earlier successful frames cannot satisfy the wait.
  let ready = false;
  let draws = 0;
  const receipt = await waitForAssets(
    4,
    () => [{ id: 1, kind: "mask", source: "actual.svg", ready }],
    () => {
      return promiseFrom(() => {
        ticks++;
        ready = ticks >= 2;
      });
    },
    () => {
      draws++;
      if (draws === 1) return; // A drawable may be unavailable.
      presentations++;
      if (draws === 2) ready = false; // Backing changed during presentation.
    },
    () => presentations,
  );
  expect(ticks).toBe(4);
  expect(draws).toBe(3);
  expect(receipt).toEqual({
    readyAtPresentedFrames: 101,
    afterPresentedFrames: 102,
    requiredAssets: 1,
  });
});

test("failed reads and an empty visible asset set fail within the bounded deadline", async () => {
  for (const assets of [
    [],
    [{ id: 1, kind: "image" as const, source: "missing.svg", ready: false }],
  ]) {
    let ticks = 0;
    let draws = 0;
    await rejects(
      waitForAssets(
        3,
        () => assets,
        () => {
          return promiseFrom(() => {
            ticks++;
          });
        },
        () => {
          draws++;
        },
        () => 999,
      ),
      /within 3 frames/,
    );
    expect(ticks).toBe(3);
    expect(draws).toBe(0);
  }
});
