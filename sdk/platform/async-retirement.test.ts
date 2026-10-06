import { expect, test } from "bun:test";
import { AsyncRetirement } from "./async-retirement.ts";

test("retirement awaits work added while draining and retains exact failures", async () => {
  const owner = new AsyncRetirement();
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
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
  first.resolve();
  await Promise.resolve();
  expect(finished).toBe(false);
  second.reject(reason);
  expect(await draining).toBe(reason);
  await expect(owner.settled()).rejects.toBe(reason);
});
