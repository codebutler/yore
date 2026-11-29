import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { expect, test } from "bun:test";
import { ShareStarts } from "./share-starts.ts";

test("close awaits an unpublished start and cancels attachment after its async work", async () => {
  const starts = new ShareStarts<object>();
  const entry = {};
  const identity = Promise.withResolvers<undefined>();
  let attached = false,
    stopped = false;
  const ready = starts.run(entry, async (signal) => {
    await identity.promise;
    signal.throwIfAborted();
    attached = true;
  });
  const rejection = ready.catch((error: unknown) => error);
  await Promise.resolve();
  const stop = starts.cancel(entry).then(() => {
    stopped = true;
  });
  await Promise.resolve();
  expect(stopped).toBe(false);
  identity.resolve();
  await stop;
  expect(await rejection).toBeInstanceOf(Error);
  expect(attached).toBe(false);
});

test("new starts wait for old retirement and old errors retain identity", async () => {
  const starts = new ShareStarts<string>();
  const leaving = Promise.withResolvers<undefined>();
  const order: string[] = [];
  const first = starts.run("old", async (signal) => {
    order.push("old");
    await leaving.promise;
    order.push("retired");
    signal.throwIfAborted();
  });
  const firstResult = first.catch((error: unknown) => error);
  await Promise.resolve();
  const second = starts.run("new", () => {
    return fixturePromise(() => {
      order.push("new");
    });
  });
  await Promise.resolve();
  expect(order).toEqual(["old"]);
  leaving.resolve();
  await second;
  expect(await firstResult).toBeInstanceOf(Error);
  expect(order).toEqual(["old", "retired", "new"]);
  const failure = new Error("transport failed");
  const transport = Promise.withResolvers<undefined>();
  const failed = starts.run("bad", async () => {
    await transport.promise;
    throw failure;
  });
  const rejected = failed.catch((error: unknown) => error);
  await Promise.resolve();
  const cancelled = starts.cancel("bad");
  transport.resolve();
  expect(cancelled).rejects.toBe(failure);
  await Promise.resolve();
  expect(await rejected).toBe(failure);
});
