import { expect, test } from "bun:test";
import { shareRetirement } from "./share-retirement.ts";

test("concurrent and reentrant stops share one receipt and await transport before document destruction", async () => {
  const order: string[] = [];
  const transport = Promise.withResolvers<undefined>();
  let reentrant: Promise<void> | undefined;
  const stop = shareRetirement([
    () => {
      order.push("detach");
      reentrant = stop();
    },
    async () => {
      order.push("leave");
      await transport.promise;
    },
    () => {
      order.push("destroy");
    },
  ]);
  const first = stop();
  expect(stop()).toBe(first);
  await Promise.resolve();
  await Promise.resolve();
  expect(reentrant).toBe(first);
  expect(order).toEqual(["detach", "leave"]);
  transport.resolve();
  await first;
  expect(order).toEqual(["detach", "leave", "destroy"]);
});

test("retirement attempts all cleanup and retains exact single failure identity", async () => {
  const failure = new Error("leave failed");
  let destroyed = false;
  const stop = shareRetirement([
    () => {
      throw failure;
    },
    () => {
      destroyed = true;
    },
  ]);
  expect(stop()).rejects.toBe(failure);
  await Promise.resolve();
  expect(destroyed).toBe(true);
  expect(stop()).rejects.toBe(failure);
  await Promise.resolve();
});
