import { expect, test } from "bun:test";
import { createWasiShim, normalizeWasiPath } from "./wasi-shim.ts";

test("normalizeWasiPath resolves slashes, dot, and dotdot", () => {
  expect(normalizeWasiPath("")).toBe("/");
  expect(normalizeWasiPath("/a/b/../c/./d/")).toBe("/a/c/d");
  expect(normalizeWasiPath("../../etc/passwd")).toBe("/etc/passwd");
});

test("createWasiShim exposes all required WASI preview-1 imports and manages in-memory files", () => {
  const stdout: string[] = [];
  const shim = createWasiShim({
    args: ["AfterTalkGUI.wasm"],
    onStdout: (line) => stdout.push(line),
  });
  const mem = new WebAssembly.Memory({ initial: 2 });
  shim.setMemory(mem);

  shim.writeFile("/tmp/hello/greeting.txt", new TextEncoder().encode("Hello Classic Mac"));
  const read = shim.readFile("/tmp/hello/greeting.txt");
  expect(read).not.toBeNull();
  if (!read) throw new Error("expected file bytes");
  expect(new TextDecoder().decode(read)).toBe("Hello Classic Mac");
  expect(shim.listPaths()).toContain("/tmp/hello/greeting.txt");

  // Exercise fd_write to stdout via linear memory iovec
  const view = new DataView(mem.buffer);
  const bytes = new TextEncoder().encode("AppleTalk OK\n");
  new Uint8Array(mem.buffer, 1024, bytes.length).set(bytes);
  view.setUint32(512, 1024, true);
  view.setUint32(516, bytes.length, true);
  const fdWrite = shim.imports["fd_write"] as (
    fd: number,
    iovs: number,
    len: number,
    nwritten: number,
  ) => number;
  expect(fdWrite(1, 512, 1, 520)).toBe(0);
  expect(view.getUint32(520, true)).toBe(bytes.length);
  expect(stdout).toEqual(["AppleTalk OK"]);

  // Exercise random_get
  const randomGet = shim.imports["random_get"] as (buf: number, len: number) => number;
  expect(randomGet(2048, 32)).toBe(0);
});
