// Exercises the vendored HlpParser against a real WinHelp file (winhlp32.hlp).
// hlp-parser.js is a classic script (module.exports / window.HlpParser); load
// it through vm so bun's ESM loader doesn't swallow the exports.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { createContext, runInContext } from "vm";
import { resolve } from "path";

function loadHlpParser(): new (data: Uint8Array) => {
  parse(): boolean;
  helpTitle: string;
  topics: Array<{ title: string; text: string }>;
} {
  const code = readFileSync(
    resolve(import.meta.dir, "../../../vendor/wine-assembly/lib/hlp-parser.js"),
    "utf8",
  );
  const sandbox: {
    module: { exports: Record<string, unknown> };
    exports: Record<string, unknown>;
    window?: { HlpParser?: unknown };
    console: Console;
  } = {
    module: { exports: {} },
    exports: {},
    console,
  };
  sandbox.module.exports = sandbox.exports;
  runInContext(code, createContext(sandbox), { filename: "hlp-parser.js" });
  const Ctor = sandbox.module.exports.HlpParser as new (data: Uint8Array) => {
    parse(): boolean;
    helpTitle: string;
    topics: Array<{ title: string; text: string }>;
  };
  if (typeof Ctor !== "function") throw new Error("HlpParser missing from module.exports");
  return Ctor;
}

describe("HlpParser (winhlp32.hlp)", () => {
  test("extracts title + topics from a vendored WinHelp file", () => {
    const HlpParser = loadHlpParser();
    const data = new Uint8Array(
      readFileSync(resolve(import.meta.dir, "../../../vendor/wine-demos/winhlp32/winhlp32.hlp")),
    );
    const parser = new HlpParser(data);
    expect(parser.parse()).toBe(true);
    expect(parser.helpTitle).toBe("Help for Windows Help");
    expect(parser.topics.length).toBeGreaterThan(0);
  });
});
