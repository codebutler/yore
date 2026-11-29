import { expect, test } from "bun:test";
import { archiveErrorText } from "./archive-error.ts";

test("archive diagnostics retain nullable and falsy-message fallbacks", () => {
  for (const value of [null, undefined, false, 42, {}, { message: "" }, { message: 0 }])
    expect(archiveErrorText(value, "read failed")).toBe("read failed");
});

test("archive diagnostics preserve native message getters and interpolation", () => {
  const hints: string[] = [];
  const message = {
    [Symbol.toPrimitive](hint: string) {
      expect(this).toBe(message);
      hints.push(hint);
      return "disk full";
    },
  };
  const failure = {
    get message() {
      expect(this).toBe(failure);
      return message;
    },
  };
  expect(archiveErrorText(failure, "fallback")).toBe("disk full");
  expect(hints).toEqual(["string"]);
  expect(() => archiveErrorText({ message: Symbol("message") }, "fallback")).toThrow(TypeError);
});

test("archive diagnostics retain primitive getter receivers and original failures", () => {
  const previous = Object.getOwnPropertyDescriptor(String.prototype, "message");
  const observed: { receiver?: unknown } = {};
  Object.defineProperty(String.prototype, "message", {
    configurable: true,
    get(this: unknown) {
      observed.receiver = this;
      return "string failure";
    },
  });
  try {
    expect(archiveErrorText("raw rejection", "fallback")).toBe("string failure");
    expect(observed.receiver).toBe("raw rejection");
  } finally {
    if (previous) Object.defineProperty(String.prototype, "message", previous);
    else Reflect.deleteProperty(String.prototype, "message");
  }
  const failure = new Error("getter failed");
  try {
    archiveErrorText(
      {
        get message() {
          throw failure;
        },
      },
      "fallback",
    );
    throw new Error("getter failure must escape");
  } catch (error) {
    expect(error).toBe(failure);
  }
});
