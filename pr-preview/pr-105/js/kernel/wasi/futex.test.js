// @ts-nocheck
import { test, expect, describe } from "bun:test";
import {
  createSab,
  viewsOf,
  encodeRequest,
  decodeRequest,
  encodeResponse,
  decodeResponse,
  encodeSpawn,
  decodeSpawn,
  encodeSpawnResult,
  decodeSpawnResult,
  createServicer,
  OP,
  DATA_OFFSET,
} from "./futex.js";
import { MemVfs, toAsyncVfs, ERRNO } from "./sync-vfs.js";

const enc = (s) => new TextEncoder().encode(s);
const dec = (b) => new TextDecoder().decode(b);

describe("futex codec (pure, no worker)", () => {
  // A plain (non-shared) buffer is fine for codec round-trips — we never call
  // Atomics.wait here.
  const mkViews = (dataBytes = 256) => viewsOf(new ArrayBuffer(DATA_OFFSET + dataBytes));

  test("READ request round-trips path + offset + length", () => {
    const v = mkViews();
    encodeRequest(v, OP.READ, { path: "/Home/a.txt", offset: 4, argLen: 16 });
    const req = decodeRequest(v);
    expect(req.op).toBe(OP.READ);
    expect(req.path).toBe("/Home/a.txt");
    expect(req.offset).toBe(4);
    expect(req.argLen).toBe(16);
    expect(req.writeData).toBeNull();
  });

  test("WRITE request carries the data payload after the path", () => {
    const v = mkViews();
    const payload = enc("xyz");
    encodeRequest(v, OP.WRITE, { path: "/f", offset: 2, argLen: payload.length, data: payload });
    const req = decodeRequest(v);
    expect(req.op).toBe(OP.WRITE);
    expect(req.path).toBe("/f");
    expect(req.offset).toBe(2);
    expect(dec(req.writeData)).toBe("xyz");
  });

  test("response round-trips bytes + status + wrote", () => {
    const v = mkViews();
    encodeResponse(v, { bytes: enc("result") });
    let res = decodeResponse(v);
    expect(res.status).toBe(0);
    expect(dec(res.bytes)).toBe("result");

    encodeResponse(v, { wrote: 9 });
    res = decodeResponse(v);
    expect(res.wrote).toBe(9);
    expect(res.bytes.length).toBe(0);

    encodeResponse(v, { status: ERRNO.ENOENT });
    expect(decodeResponse(v).status).toBe(ERRNO.ENOENT);
  });

  test("over-capacity request throws EMSGSIZE", () => {
    const v = mkViews(8);
    expect(() => encodeRequest(v, OP.READ, { path: "x".repeat(64) })).toThrow(/EMSGSIZE/);
  });

  test("over-capacity response downgrades to EMSGSIZE", () => {
    const v = mkViews(8);
    encodeResponse(v, { bytes: enc("way too long for eight bytes") });
    expect(decodeResponse(v).status).toBe(ERRNO.EMSGSIZE);
  });
});

describe("OP.SPAWN codec (pure, no worker)", () => {
  const mkViews = (dataBytes = 4096) => viewsOf(new ArrayBuffer(DATA_OFFSET + dataBytes));

  // Build a NUL-separated argbuf the same way cb_spawn.c does
  function makeArgbuf(...args) {
    const chunks = args.map((a) => new TextEncoder().encode(a + "\0"));
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const buf = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      buf.set(c, off);
      off += c.length;
    }
    return buf;
  }

  test("encodeSpawn / decodeSpawn round-trips argv", () => {
    const v = mkViews();
    const args = ["ls", "-la", "/Home"];
    const argbuf = makeArgbuf(...args);
    encodeSpawn(v, argbuf, args.length);
    expect(v.ctrl[0 + 1]).toBe(OP.SPAWN); // I_OP slot
    const { argv } = decodeSpawn(v);
    expect(argv).toEqual(args);
  });

  test("encodeSpawnResult / decodeSpawnResult round-trips exit code", () => {
    const v = mkViews();
    encodeSpawnResult(v, 42);
    expect(decodeSpawnResult(v)).toBe(42);
    encodeSpawnResult(v, 0);
    expect(decodeSpawnResult(v)).toBe(0);
    encodeSpawnResult(v, 127);
    expect(decodeSpawnResult(v)).toBe(127);
  });

  test("over-capacity argbuf throws EMSGSIZE", () => {
    const v = mkViews(8);
    const bigBuf = new Uint8Array(16);
    expect(() => encodeSpawn(v, bigBuf, 1)).toThrow(/EMSGSIZE/);
  });
});

describe("OP.SPAWN end-to-end (servicer + Worker + SAB)", () => {
  test("servicer calls spawn callback and returns exit code to worker", async () => {
    const sab = createSab(64 * 1024);
    const mem = MemVfs.from({ Home: { "a.txt": "hello" } });
    let spawnedArgv = null;
    const servicer = createServicer(sab, toAsyncVfs(mem), {
      spawn: async (argv) => {
        spawnedArgv = argv;
        return 42; // mock exit code
      },
    });

    const worker = new Worker(new URL("./spawn.worker.fixture.js", import.meta.url), {
      type: "module",
    });

    const result = await new Promise((resolve, reject) => {
      worker.onmessage = (e) => {
        if (e.data === "go") {
          servicer.service();
          return;
        }
        if (e.data?.error) reject(new Error(e.data.error));
        if (e.data?.result !== undefined) resolve(e.data.result);
      };
      worker.onerror = (e) => reject(e.error ?? new Error(String(e.message ?? e)));
      worker.postMessage({ sab });
      worker.postMessage("run");
    });
    worker.terminate();

    expect(result.exitCode).toBe(42);
    expect(result.argv).toEqual(["grep", "-r", "pattern", "/Home"]);
    expect(spawnedArgv).toEqual(["grep", "-r", "pattern", "/Home"]);
  }, 10000);
});

describe("futex bridge end-to-end (real Worker + SAB + Atomics)", () => {
  test("a worker drives a live, lazy SyncVfs over the async backing", async () => {
    const sab = createSab(64 * 1024);
    const mem = MemVfs.from({ Home: { "a.txt": "alpha", "b.txt": "bravo", docs: {} } });
    const servicer = createServicer(sab, toAsyncVfs(mem));

    const worker = new Worker(new URL("./futex.worker.fixture.js", import.meta.url), {
      type: "module",
    });

    const result = await new Promise((resolve, reject) => {
      worker.onmessage = (e) => {
        if (e.data === "go") {
          servicer.service();
          return;
        }
        if (e.data?.error) reject(new Error(e.data.error));
        if (e.data?.result) resolve(e.data.result);
      };
      worker.onerror = (e) => reject(e.error ?? new Error(String(e.message ?? e)));
      worker.postMessage({ sab });
      worker.postMessage("run");
    });
    worker.terminate();

    expect(result.homeStat).toEqual({ type: "dir", size: 0 });
    expect(result.names.sort()).toEqual(["a.txt:file", "b.txt:file", "docs:dir"]);
    // unknown-working-set walk: files discovered + read at runtime
    expect(result.files).toEqual({ "a.txt": "alpha", "b.txt": "bravo" });
    expect(result.wrote).toBe(7);
    expect(result.newReadBack).toBe("written");
    expect(result.afterMkdir).toContain("sub");
    expect(result.afterRemoveStat).toBeNull();
    expect(result.readErr).toBe("ENOENT");
    expect(result.mkdirErr).toBe("EEXIST");

    // The worker's mutations went through the bridge to the SAME live backing
    // (no prefetch/snapshot): the servicer mutated `mem` directly.
    expect(mem.stat("/Home/sub")).toEqual({ type: "dir", size: 0 });
    expect(mem.stat("/Home/new.txt")).toBeNull();
  }, 15000);
});
