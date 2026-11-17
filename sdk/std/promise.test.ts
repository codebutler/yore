import { expect, test } from "bun:test";
import { promiseFrom, rejected } from "./promise.ts";

test("promiseFrom runs eagerly, adopts results and returns a fresh promise", async () => {
  const order: string[] = [];
  const original = Promise.resolve({ id: 1 });
  const result = promiseFrom(() => {
    order.push("operation");
    return original;
  });
  order.push("returned");
  expect(order).toEqual(["operation", "returned"]);
  expect(result).not.toBe(original);
  expect(await result).toBe(await original);
});

test("promiseFrom retains synchronous thrown identity and thenable assimilation", async () => {
  const reason = new Error("original");
  const rejected = promiseFrom(() => {
    throw reason;
  });
  let caught: unknown;
  try {
    await rejected;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBe(reason);
  const order: string[] = [];
  const value = promiseFrom(() => ({
    // oxlint-disable-next-line unicorn/no-thenable -- This fixture tests genuine PromiseLike assimilation.
    then<TResult1 = number, TResult2 = never>(
      fulfill?: ((value: number) => TResult1 | PromiseLike<TResult1>) | null,
      reject?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ): PromiseLike<TResult1 | TResult2> {
      order.push("then");
      return Promise.resolve(7).then(fulfill, reject);
    },
  }));
  expect(order).toEqual([]);
  expect(await value).toBe(7);
  expect(order).toEqual(["then"]);
});

test("rejected preserves an arbitrary rejection reason by identity", async () => {
  const reason = { cancelled: true };
  const result = await rejected(reason).then(
    () => null,
    (error: unknown) => error,
  );
  expect(result).toBe(reason);
});
