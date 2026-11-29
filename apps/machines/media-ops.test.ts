import { fixturePromise } from "../../sdk/std/testing/promise.ts";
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
  const second = q.enqueue(() => {
    return fixturePromise(() => {
      events.push("second:start");
      return "ok";
    });
  });

  await Promise.resolve();
  events.push("after-enqueue");
  releaseFirst();

  expect(first).rejects.toThrow("boom");
  await Promise.resolve();
  expect(second).resolves.toBe("ok");
  await Promise.resolve();
  expect(events).toEqual(["first:start", "after-enqueue", "first:end", "second:start"]);
});

test("CD media state changes only after confirmed insert/eject operations", () => {
  expect(nextCdMediaState("empty", "eject")).toBe("empty");
  expect(nextCdMediaState("empty", "insert")).toBe("inserted");
  expect(nextCdMediaState("inserted", "insert")).toBe("inserted");
  expect(nextCdMediaState("inserted", "eject")).toBe("empty");
});

test("the first media operation stays eager and retains native Promise and failure identities", async () => {
  const completed = Promise.resolve("inserted");
  const calls: string[] = [];
  const first = createAsyncOperationQueue().enqueue(() => {
    calls.push("insert");
    return completed;
  });
  expect(calls).toEqual(["insert"]);
  expect(first).toBe(completed);
  expect(await first).toBe("inserted");
  const failure = { media: "unavailable" };
  const queue = createAsyncOperationQueue();
  const failed = queue.enqueue(() => {
    calls.push("failed");
    // oxlint-disable-next-line typescript/only-throw-error -- Exercise preservation of a host's original non-Error failure.
    throw failure;
  });
  expect(calls).toEqual(["insert", "failed"]);
  expect(await failed.catch((error: unknown) => error)).toBe(failure);
  expect(await queue.enqueue(() => Promise.resolve("retry"))).toBe("retry");
});
