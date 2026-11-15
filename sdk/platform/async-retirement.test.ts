import { expect, test } from "bun:test";
import { AsyncRetirement } from "./async-retirement.ts";

test("retirement awaits work added while draining and retains exact failures", async () => {
  const owner = new AsyncRetirement();
  const first = Promise.withResolvers<undefined>();
  const second = Promise.withResolvers<undefined>();
  owner.own(first.promise);
  let finished = false;
  const reason = { failure: true };
  const draining = owner.settled().then(
    () => {
      finished = true;
    },
    (error: unknown) => error,
  );
  owner.own(second.promise);
  first.resolve(undefined);
  await Promise.resolve();
  expect(finished).toBe(false);
  second.reject(reason);
  expect(await draining).toBe(reason);
  {
    expect(owner.settled()).rejects.toBe(reason);
    await Promise.resolve();
  }
});

test("duplicate ownership of the same pending completion retains one exact failure", async () => {
  const owner = new AsyncRetirement();
  const ending = Promise.withResolvers<undefined>();
  const failure = new Error("single resource failed");
  owner.own(ending.promise);
  owner.own(ending.promise);
  const draining = owner.settled().then(
    () => undefined,
    (error: unknown) => error,
  );
  ending.reject(failure);
  expect(await draining).toBe(failure);
});
