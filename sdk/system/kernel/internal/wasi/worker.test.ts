// @ts-nocheck
// Route B end-to-end: the REAL coreutils.wasm runs in a Worker, reaching the
// VFS + stdin over the futex bridge while the main thread services the async
// backing. Headless (Bun has Workers + SAB + Atomics; no COOP/COEP needed).
import { test, expect, describe, beforeAll } from "bun:test";
import { loadCoreutils, makeWorkerCoreutilsRunner } from "./coreutils.ts";
import { MemVfs, toAsyncVfs } from "./sync-vfs.ts";
import { createKernel } from "../../../kernel.ts";

const enc = (s) => new TextEncoder().encode(s);
const dec = (b) => new TextDecoder().decode(b);
const tick = () => new Promise((r) => setTimeout(r, 20));

let MOD;
let APPLETS;
beforeAll(async () => {
  ({ module: MOD, applets: APPLETS } = await loadCoreutils());
});

function kernelOver(mem) {
  return createKernel({
    wasiRunner: makeWorkerCoreutilsRunner({
      module: MOD,
      applets: APPLETS,
      asyncVfs: toAsyncVfs(mem),
    }),
  });
}
const ended = (k) => {
  const s = k.pipe();
  s.end();
  return s;
};

describe("coreutils in a worker, VFS over the futex", () => {
  test("ls reads the async VFS through the futex", async () => {
    const mem = MemVfs.from({ Home: { "a.txt": "1", "b.txt": "2", sub: {} } });
    const k = kernelOver(mem);
    const out = k.pipe();
    const code = await k
      .spawn({ argv: ["ls", "/Home"], stdin: ended(k), stdout: out, cwd: "/" })
      .wait();
    out.end();
    expect(code).toBe(0);
    expect(
      dec(await out.readAll())
        .split(/\s+/)
        .filter(Boolean)
        .sort(),
    ).toEqual(["a.txt", "b.txt", "sub"]);
  }, 15000);

  test("mkdir writes back to the async VFS", async () => {
    const mem = MemVfs.from({ Home: {} });
    const k = kernelOver(mem);
    const code = await k
      .spawn({ argv: ["mkdir", "/Home/new"], stdin: ended(k), stdout: k.pipe(), cwd: "/" })
      .wait();
    expect(code).toBe(0);
    expect(mem.stat("/Home/new")).toEqual({ type: "dir", size: 0 });
  }, 15000);

  test("cat reads a VFS file over the futex", async () => {
    const mem = MemVfs.from({ "f.txt": "live\nbytes\n" });
    const k = kernelOver(mem);
    const out = k.pipe();
    await k.spawn({ argv: ["cat", "/f.txt"], stdin: ended(k), stdout: out, cwd: "/" }).wait();
    out.end();
    expect(dec(await out.readAll())).toBe("live\nbytes\n");
  }, 15000);
});

describe("blocking stdin over the futex", () => {
  test("wc -c reads streamed stdin", async () => {
    const k = kernelOver(new MemVfs());
    const stdin = k.pipe();
    const out = k.pipe();
    const p = k.spawn({ argv: ["wc", "-c"], stdin, stdout: out, cwd: "/" });
    stdin.write(enc("12345"));
    stdin.end();
    await p.wait();
    out.end();
    expect(dec(await out.readAll()).trim()).toBe("5");
  }, 15000);

  test("sort consumes multi-chunk stdin", async () => {
    const k = kernelOver(new MemVfs());
    const stdin = k.pipe();
    const out = k.pipe();
    const p = k.spawn({ argv: ["sort"], stdin, stdout: out, cwd: "/" });
    stdin.write(enc("banana\n"));
    stdin.write(enc("apple\n"));
    stdin.write(enc("cherry\n"));
    stdin.end();
    await p.wait();
    out.end();
    expect(dec(await out.readAll())).toBe("apple\nbanana\ncherry\n");
  }, 15000);
});

describe("preemption", () => {
  test("^C (SIGINT) terminates a process blocked on stdin → exit 130", async () => {
    const k = kernelOver(new MemVfs());
    const stdin = k.pipe(); // never ends → cat blocks on the futex
    const out = k.pipe();
    const p = k.spawn({ argv: ["cat"], stdin, stdout: out, cwd: "/" });
    await tick();
    k.kill(p.pid, "SIGINT");
    expect(await p.wait()).toBe(130);
  }, 15000);
});

describe("unknown command", () => {
  test("exits 127 without spawning a worker", async () => {
    const k = kernelOver(new MemVfs());
    const err = k.pipe();
    const code = await k
      .spawn({ argv: ["nosuchtool"], stdin: ended(k), stderr: err, stdout: k.pipe() })
      .wait();
    err.end();
    expect(code).toBe(127);
    expect(dec(await err.readAll())).toContain("command not found");
  }, 15000);
});
