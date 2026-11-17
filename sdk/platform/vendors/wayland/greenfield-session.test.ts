import { expect, test } from "bun:test";
import { receiveGreenfieldMessage } from "./greenfield-session.ts";

const message = { buffer: new Uint32Array([7, 8]), fds: [] };

test("guest messages and custom completion handlers retain their receivers and values", () => {
  const reason = { rejected: true };
  const seen: unknown[] = [];
  const completion = {
    catch(handler: (value: unknown) => unknown) {
      expect(this).toBe(completion);
      handler(reason);
      return "ignored completion value";
    },
  };
  const connection = {
    message(value: typeof message) {
      expect(this).toBe(connection);
      expect(value).toBe(message);
      return completion;
    },
  };
  receiveGreenfieldMessage(connection, message, (value) => seen.push(value));
  expect(seen).toEqual([reason]);
  expect(seen[0]).toBe(reason);
});

test("an asynchronous vendor rejection is observed without replacing its reason", async () => {
  const reason = new Error("invalid guest packet");
  const seen: unknown[] = [];
  receiveGreenfieldMessage({ message: () => Promise.reject(reason) }, message, (value) =>
    seen.push(value),
  );
  expect(seen).toEqual([]);
  await Promise.resolve();
  expect(seen).toEqual([reason]);
  expect(seen[0]).toBe(reason);
});

test("synchronous failures escape to the session's existing error boundary", () => {
  const reason = new Error("synchronous decoder failure");
  expect(() => {
    receiveGreenfieldMessage(
      {
        message: () => {
          throw reason;
        },
      },
      message,
      () => {},
    );
  }).toThrow(reason);
  receiveGreenfieldMessage({ message: () => undefined }, message, () => {
    throw new Error("unexpected rejection");
  });
  expect(() => {
    receiveGreenfieldMessage({ message: () => ({ catch: 42 }) }, message, () => {});
  }).toThrow(TypeError);
});
