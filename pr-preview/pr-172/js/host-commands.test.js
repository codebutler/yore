// @ts-nocheck
import { test, expect, describe } from "bun:test";
import { createHostCommands, installHostCommands } from "./host-commands.js";

const dec = (b) => new TextDecoder().decode(b);

function fakeCtx(argv) {
  const o = [];
  const e = [];
  return {
    argv,
    stdout: { write: (b) => o.push(dec(b)) },
    stderr: { write: (b) => e.push(dec(b)) },
    out: () => o.join(""),
    err: () => e.join(""),
  };
}

describe("createHostCommands", () => {
  test("open routes to the desktop dep with trailing args", async () => {
    const calls = [];
    const m = createHostCommands({
      open: async (t, a) => calls.push(["open", t, a]),
      quit: async () => {},
    });
    const ctx = fakeCtx(["open", "calc", "extra"]);
    expect(await m.get("open")(ctx)).toBe(0);
    expect(calls).toEqual([["open", "calc", ["extra"]]]);
  });

  test("open without a target prints usage and fails", async () => {
    const m = createHostCommands({ open: async () => {}, quit: async () => {} });
    const ctx = fakeCtx(["open"]);
    expect(await m.get("open")(ctx)).toBe(1);
    expect(ctx.err()).toContain("usage");
  });

  test("open surfaces a desktop error on stderr", async () => {
    const m = createHostCommands({
      open: async () => {
        throw new Error("bogus: not an app");
      },
      quit: async () => {},
    });
    const ctx = fakeCtx(["open", "bogus"]);
    expect(await m.get("open")(ctx)).toBe(1);
    expect(ctx.err()).toContain("not an app");
  });

  test("quit routes to the desktop dep", async () => {
    const calls = [];
    const m = createHostCommands({ open: async () => {}, quit: async (t) => calls.push(t) });
    const ctx = fakeCtx(["quit", "doom"]);
    expect(await m.get("quit")(ctx)).toBe(0);
    expect(calls).toEqual(["doom"]);
  });

  test("quit surfaces a desktop error on stderr", async () => {
    const m = createHostCommands({
      open: async () => {},
      quit: async () => {
        throw new Error("doom: not running");
      },
    });
    const ctx = fakeCtx(["quit", "doom"]);
    expect(await m.get("quit")(ctx)).toBe(1);
    expect(ctx.err()).toContain("not running");
  });
});

describe("installHostCommands", () => {
  test("registers every command as a kernel builtin and returns the names", () => {
    const registered = new Map();
    const kernel = { register: (n, fn) => registered.set(n, fn) };
    const names = installHostCommands(kernel, { open: async () => {}, quit: async () => {} });
    expect(names.sort()).toEqual(["open", "quit"]);
    expect([...registered.keys()].sort()).toEqual(["open", "quit"]);
  });
});
