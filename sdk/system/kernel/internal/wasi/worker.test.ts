// Route B end-to-end: the REAL coreutils.wasm runs in a Worker, reaching the
// VFS + stdin over the futex bridge while the main thread services the async
// backing. Headless (Bun has Workers + SAB + Atomics; no COOP/COEP needed).
import { test, expect, describe, beforeAll } from "bun:test";
import { loadCoreutils, makeWorkerBinRunner } from "./coreutils.ts";
import { MemVfs, toAsyncVfs } from "./sync-vfs.ts";
import { Pipe, run, spawn } from "./applet-run.fixture.ts";

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);
const tick = () => new Promise((r) => setTimeout(r, 20));

let MOD: WebAssembly.Module;
let APPLETS: string[];
beforeAll(async () => {
  ({ module: MOD, applets: APPLETS } = await loadCoreutils());
});

function runnerOver(mem: MemVfs) {
  return makeWorkerBinRunner({
    packages: [{ argv0: "coreutils", module: MOD, applets: APPLETS }],
    asyncVfs: toAsyncVfs(mem),
  });
}

describe("coreutils in a worker, VFS over the futex", () => {
  test("ls reads the async VFS through the futex", async () => {
    const mem = MemVfs.from({ Home: { "a.txt": "1", "b.txt": "2", sub: {} } });
    const { code, out } = await run(runnerOver(mem), { argv: ["ls", "/Home"] });
    expect(code).toBe(0);
    expect(out.split(/\s+/).filter(Boolean).sort()).toEqual(["a.txt", "b.txt", "sub"]);
  }, 15000);

  test("mkdir writes back to the async VFS", async () => {
    const mem = MemVfs.from({ Home: {} });
    const { code } = await run(runnerOver(mem), { argv: ["mkdir", "/Home/new"] });
    expect(code).toBe(0);
    expect(mem.stat("/Home/new")).toEqual({ type: "dir", size: 0 });
  }, 15000);

  test("cat reads a VFS file over the futex", async () => {
    const mem = MemVfs.from({ "f.txt": "live\nbytes\n" });
    const { out } = await run(runnerOver(mem), { argv: ["cat", "/f.txt"] });
    expect(out).toBe("live\nbytes\n");
  }, 15000);
});

describe("blocking stdin over the futex", () => {
  test("wc -c reads streamed stdin", async () => {
    const stdin = new Pipe();
    const p = spawn(runnerOver(new MemVfs()), { argv: ["wc", "-c"], stdin });
    stdin.write(enc("12345"));
    stdin.end();
    await p.done;
    expect(dec(await p.stdout.readAll()).trim()).toBe("5");
  }, 15000);

  test("a write of nothing does not end stdin", async () => {
    const stdin = new Pipe();
    const p = spawn(runnerOver(new MemVfs()), { argv: ["wc", "-c"], stdin });
    for (const part of ["", "123", "", "", "45"]) stdin.write(enc(part));
    stdin.end();
    await p.done;
    expect(dec(await p.stdout.readAll()).trim()).toBe("5");
  }, 15000);

  test("sort consumes multi-chunk stdin", async () => {
    const stdin = new Pipe();
    const p = spawn(runnerOver(new MemVfs()), { argv: ["sort"], stdin });
    stdin.write(enc("banana\n"));
    stdin.write(enc("apple\n"));
    stdin.write(enc("cherry\n"));
    stdin.end();
    await p.done;
    expect(dec(await p.stdout.readAll())).toBe("apple\nbanana\ncherry\n");
  }, 15000);
});

describe("preemption", () => {
  test("^C (SIGINT) terminates a process blocked on stdin → exit 130", async () => {
    // stdin never ends → cat blocks on the futex
    const p = spawn(runnerOver(new MemVfs()), { argv: ["cat"], stdin: new Pipe() });
    await tick();
    p.interrupt();
    expect(await p.done).toBe(130);
  }, 15000);
});

describe("unknown command", () => {
  test("exits 127 without spawning a worker", async () => {
    const { code, err } = await run(runnerOver(new MemVfs()), { argv: ["nosuchtool"] });
    expect(code).toBe(127);
    expect(err).toContain("command not found");
  }, 15000);
});
