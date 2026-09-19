import { describe, expect, test } from "bun:test";
import { faultFromEvent } from "./lifecycle.ts";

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
    ).toEqual({ error, message: "Uncaught Error: boom", filename: "a.js", line: 3, column: 4 });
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
    expect(fault.message).toContain("blob:abc:6751:7");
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
  });
});
