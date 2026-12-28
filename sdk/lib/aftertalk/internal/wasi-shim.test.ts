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

test("createWasiShim supports getXattr/setXattr/removeXattr/listXattr and emits mutations", () => {
  const shim = createWasiShim();
  const mem = new WebAssembly.Memory({ initial: 2 });
  shim.setMemory(mem);

  const events: Array<{ op: string; path: string; name?: string; size?: number | null }> = [];
  shim.setMutationObserver((ev) => {
    if (ev.op === "xattr") {
      events.push({
        op: ev.op,
        path: ev.path,
        name: ev.name,
        size: ev.bytes ? ev.bytes.byteLength : null,
      });
    } else {
      events.push({ op: ev.op, path: ev.path });
    }
  });

  const target = "/home/aftertalk/Shared/ClassicApp";
  expect(shim.listPaths()).not.toContain("/home/aftertalk/Shared");
  expect(shim.listXattr(target)).toBeNull();
  expect(shim.setXattr(target, "com.apple.FinderInfo", new Uint8Array(32))).toBe(false);

  shim.writeFile(target, new Uint8Array([1, 2, 3]));
  expect(shim.listXattr(target)).toEqual([]);

  const finderInfo = new Uint8Array(32);
  finderInfo.set(new TextEncoder().encode("APPLMACS"), 0);
  const rsrcFork = new Uint8Array([0x00, 0x00, 0x01, 0x00, 0xde, 0xad, 0xbe, 0xef]);

  expect(shim.setXattr(target, "com.apple.ResourceFork", rsrcFork)).toBe(true);
  expect(shim.setXattr(target, "com.apple.FinderInfo", finderInfo)).toBe(true);
  expect(shim.listXattr(target)).toEqual(["com.apple.FinderInfo", "com.apple.ResourceFork"]);
  expect(shim.getXattr(target, "com.apple.ResourceFork")).toEqual(rsrcFork);
  expect(shim.getXattr(target, "com.apple.FinderInfo")).toEqual(finderInfo);
  expect(shim.getXattr(target, "missing")).toBeNull();

  // Exercise path_rename preserves xattrs
  const srcBytes = new TextEncoder().encode("home/aftertalk/Shared/ClassicApp");
  const dstBytes = new TextEncoder().encode("home/aftertalk/Shared/RenamedApp");
  new Uint8Array(mem.buffer, 1024, srcBytes.length).set(srcBytes);
  new Uint8Array(mem.buffer, 1280, dstBytes.length).set(dstBytes);
  const pathRename = shim.imports["path_rename"] as (
    oldFd: number,
    oldPtr: number,
    oldLen: number,
    newFd: number,
    newPtr: number,
    newLen: number,
  ) => number;
  expect(pathRename(3, 1024, srcBytes.length, 3, 1280, dstBytes.length)).toBe(0);
  expect(shim.listXattr("/home/aftertalk/Shared/RenamedApp")).toEqual([
    "com.apple.FinderInfo",
    "com.apple.ResourceFork",
  ]);
  expect(shim.getXattr("/home/aftertalk/Shared/RenamedApp", "com.apple.ResourceFork")).toEqual(
    rsrcFork,
  );

  // Remove xattr
  expect(shim.removeXattr("/home/aftertalk/Shared/RenamedApp", "com.apple.FinderInfo")).toBe(true);
  expect(shim.removeXattr("/home/aftertalk/Shared/RenamedApp", "com.apple.FinderInfo")).toBe(false);
  expect(shim.listXattr("/home/aftertalk/Shared/RenamedApp")).toEqual(["com.apple.ResourceFork"]);

  expect(
    events.some((e) => e.op === "xattr" && e.name === "com.apple.ResourceFork" && e.size === 8),
  ).toBe(true);
  expect(
    events.some((e) => e.op === "xattr" && e.name === "com.apple.FinderInfo" && e.size === null),
  ).toBe(true);
});
