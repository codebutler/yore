import { expect, test } from "bun:test";
import { createAsyncOperationQueue, nextCdMediaState } from "./media-ops.ts";

test("async operation queue serializes operations and continues after failures", async () => {
  const q = createAsyncOperationQueue();
  const events: string[] = [];
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });

  const first = q.enqueue(async () => {
    events.push("first:start");
    await firstGate;
    events.push("first:end");
    throw new Error("boom");
  });
  const second = q.enqueue(async () => {
    events.push("second:start");
    return "ok";
  });

  await Promise.resolve();
  events.push("after-enqueue");
  releaseFirst();

  await expect(first).rejects.toThrow("boom");
  await expect(second).resolves.toBe("ok");
  expect(events).toEqual(["first:start", "after-enqueue", "first:end", "second:start"]);
});

test("CD media state changes only after confirmed insert/eject operations", () => {
  expect(nextCdMediaState("empty", "eject")).toBe("empty");
  expect(nextCdMediaState("empty", "insert")).toBe("inserted");
  expect(nextCdMediaState("inserted", "insert")).toBe("inserted");
  expect(nextCdMediaState("inserted", "eject")).toBe("empty");
});
