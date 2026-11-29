import { fixturePromise } from "../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { ParagraphLayoutQueue } from "./paragraph-layout-queue.ts";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("layout factories enter in FIFO order within the job limit", async () => {
  const queue = new ParagraphLayoutQueue(2);
  const gates = Array.from({ length: 5 }, deferred);
  const started: number[] = [];
  const pending = gates.map((gate, index) =>
    queue.run(async () => {
      started.push(index);
      await gate.promise;
      return index;
    }),
  );
  expect(started).toEqual([0, 1]);
  gates[1].resolve();
  await pending[1];
  expect(started).toEqual([0, 1, 2]);
  gates[0].resolve();
  await pending[0];
  expect(started).toEqual([0, 1, 2, 3]);
  gates[2].resolve();
  await pending[2];
  expect(started).toEqual([0, 1, 2, 3, 4]);
  gates[3].resolve();
  gates[4].resolve();
  expect(await Promise.all(pending)).toEqual([0, 1, 2, 3, 4]);
});

test("queued cancellation allocates nothing and preserves the exact reason", async () => {
  const queue = new ParagraphLayoutQueue(1);
  const gate = deferred();
  const active = queue.run(() => gate.promise);
  const controller = new AbortController();
  const reason = { obsolete: true };
  let called = false;
  const cancelled = queue.run(() => {
    return fixturePromise(() => {
      called = true;
    });
  }, controller.signal);
  controller.abort(reason);
  expect(await cancelled.catch((error: unknown) => error)).toBe(reason);
  expect(
    await queue
      .run(() => {
        return fixturePromise(() => {
          called = true;
        });
      }, controller.signal)
      .catch((error: unknown) => error),
  ).toBe(reason);
  gate.resolve();
  await active;
  expect(called).toBe(false);
});

test("active cancellation waits for retirement and preserves its result", async () => {
  const queue = new ParagraphLayoutQueue(1);
  const gate = deferred();
  const controller = new AbortController();
  const result = {};
  const active = queue.run(async () => {
    await gate.promise;
    return result;
  }, controller.signal);
  let entered = false;
  const next = queue.run(() => {
    return fixturePromise(() => {
      entered = true;
    });
  });
  controller.abort();
  await Promise.resolve();
  expect(entered).toBe(false);
  gate.resolve();
  expect(await active).toBe(result);
  await next;
  expect(entered).toBe(true);
});

test("factory failures retain identity and release admission", async () => {
  const queue = new ParagraphLayoutQueue(1);
  for (const reason of [undefined, { failed: true }]) {
    for (const operation of [
      () => {
        // Preserve the deliberately non-Error failure identity asserted by this oracle.
        // oxlint-disable-next-line typescript/only-throw-error
        throw reason;
      },
      // Exercise rejection with the exact non-Error sentinel asserted by the oracle.
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors
      () => Promise.reject(reason),
    ]) {
      let rejected = false;
      await queue.run(operation).then(
        () => {
          throw new Error("Expected rejection");
        },
        (error: unknown) => {
          rejected = true;
          expect(error).toBe(reason);
        },
      );
      expect(rejected).toBe(true);
      expect(await queue.run(() => fixturePromise(() => "next"))).toBe("next");
    }
  }
});

test("a queued burst of synchronous failures drains without recursive admission", async () => {
  const queue = new ParagraphLayoutQueue(1);
  const gate = deferred();
  const first = queue.run(() => gate.promise);
  const reason = {};
  const pending = Array.from({ length: 10000 }, () =>
    queue.run(() => {
      // Preserve the deliberately non-Error failure identity asserted by this oracle.
      // oxlint-disable-next-line typescript/only-throw-error
      throw reason;
    }),
  );
  const settled = Promise.allSettled(pending);
  gate.resolve();
  await first;
  const results = await settled;
  expect(results.every((result) => result.status === "rejected" && result.reason === reason)).toBe(
    true,
  );
  expect(await queue.run(() => fixturePromise(() => "retired"))).toBe("retired");
});
