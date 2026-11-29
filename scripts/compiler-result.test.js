import { describe, expect, test } from "bun:test";
import { compilerFailure } from "./compiler-result.mjs";

describe("filtered compiler gate execution", () => {
  test("rejects missing, killed, and broken compiler processes", () => {
    for (const result of [
      { status: null, error: new Error("ENOENT") },
      { status: null, signal: "SIGTERM" },
      { status: 1, stderr: 'error: Script not found "tsc"' },
      { status: 127, stderr: "command not found" },
      { status: 3, stdout: "sdk/file.ts(1,1): error TS2304: Missing name" },
    ])
      expect(compilerFailure(result)).not.toBeNull();
  });
  test("accepts successful execution and ordinary diagnostics for boundary filtering", () => {
    expect(compilerFailure({ status: 0 })).toBeNull();
    for (const status of [1, 2]) {
      expect(
        compilerFailure({ status, stdout: "sdk/file.ts(1,1): error TS2304: Missing name" }),
      ).toBeNull();
    }
  });
  test("rejects configuration errors regardless of source filtering", () => {
    for (const code of [6053, 5083, 18003]) {
      expect(
        compilerFailure({ status: 1, stdout: `error TS${String(code)}: Invalid configuration` }),
      ).not.toBeNull();
    }
  });
});
