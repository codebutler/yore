import { expect, test } from "bun:test";
import { sleep } from "./time.ts";

test("invalid foreign pause conversion rejects instead of throwing from sleep", async () => {
  const pending: unknown = Reflect.apply(sleep, undefined, [Symbol("duration")]);
  if (!(pending instanceof Promise)) throw new Error("Expected a pause promise");
  await pending.then(
    () => {
      throw new Error("Expected an invalid duration to reject");
    },
    (error: unknown) => {
      expect(error).toBeInstanceOf(TypeError);
    },
  );
});
