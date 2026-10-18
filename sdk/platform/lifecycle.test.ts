import { describe, expect, test } from "bun:test";
import { errorFromRejection, faultFromEvent, pageOrigin, pageSearch } from "./lifecycle.ts";

test("a host without a browser page has no page address", () => {
  expect(pageOrigin()).toBe("");
  expect(pageSearch()).toBe("");
});

describe("faultFromEvent", () => {
  test("passes an ordinary fault through", () => {
    const error = new Error("boom");
    expect(
      faultFromEvent({
        error,
        message: "Uncaught Error: boom",
        filename: "a.js",
        lineno: 3,
        colno: 4,
      }),
    ).toEqual({
      error,
      message: "Uncaught Error: boom",
      filename: "a.js",
      line: 3,
      column: 4,
      rethrownAt: "",
    });
  });

  test("unwraps a rethrown worker error event", () => {
    const worker = {
      error: null,
      message: "Uncaught RuntimeError: memory access out of bounds",
      filename: "https://x/engine.js",
      lineno: 12,
      colno: 5,
    };
    const fault = faultFromEvent({
      error: worker,
      message: "Uncaught [object ErrorEvent]",
      filename: "blob:abc",
      lineno: 6751,
      colno: 7,
    });
    expect(fault.filename).toBe("https://x/engine.js");
    expect(fault.line).toBe(12);
    expect(fault.message).toContain("memory access out of bounds");
    expect(fault.rethrownAt).toBe("blob:abc:6751:7");
    expect(fault.error).toBeNull();
  });

  test("keeps the worker's Error when it carries one", () => {
    const error = new Error("inner");
    const fault = faultFromEvent({
      error: { error, message: "Uncaught Error: inner", filename: "w.js", lineno: 1, colno: 1 },
      message: "Uncaught [object ErrorEvent]",
      filename: "",
      lineno: 0,
      colno: 0,
    });
    expect(fault.error).toBe(error);
    expect(fault.filename).toBe("w.js");
  });

  test("ignores a look-alike without numeric positions", () => {
    const fault = faultFromEvent({
      error: { message: "x", filename: "y", lineno: "3" },
      message: "outer",
      filename: "o.js",
      lineno: 1,
      colno: 2,
    });
    expect(fault.message).toBe("outer");
    expect(fault.rethrownAt).toBe("");
  });
});

describe("errorFromRejection", () => {
  test("passes an Error through", () => {
    const error = new Error("boom");
    expect(errorFromRejection(error)).toBe(error);
  });

  test("reports an error-event reason by message and location", () => {
    const error = errorFromRejection({
      error: null,
      message: "Uncaught RuntimeError: unreachable",
      filename: "w.js",
      lineno: 9,
      colno: 2,
    });
    expect(error.message).toBe("Uncaught RuntimeError: unreachable (w.js:9:2)");
  });

  test("keeps an inner Error stack while adding the location", () => {
    const inner = new TypeError("bad");
    const error = errorFromRejection({
      error: inner,
      message: "Uncaught TypeError: bad",
      filename: "w.js",
      lineno: 9,
      colno: 2,
    });
    expect(error.message).toBe("bad (w.js:9:2)");
    expect(error.name).toBe("TypeError");
    expect(error.stack).toBe(inner.stack);
  });

  test("keeps the rethrow site of a nested event", () => {
    const error = errorFromRejection({
      error: { error: null, message: "inner", filename: "w.js", lineno: 9, colno: 2 },
      message: "Uncaught [object ErrorEvent]",
      filename: "blob:abc",
      lineno: 6751,
      colno: 7,
    });
    expect(error.message).toBe("inner (w.js:9:2; rethrown at blob:abc:6751:7)");
  });

  test("stringifies anything else", () => {
    expect(errorFromRejection("nope").message).toBe("nope");
    expect(errorFromRejection(undefined).message).toBe("Unhandled rejection");
  });
});
