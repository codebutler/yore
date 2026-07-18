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
  encodeSpawnPipeline,
  decodeSpawnPipeline,
  encodeFork,
  decodeFork,
  encodeForkCaptureResult,
  decodeForkPipeline,
  createServicer,
  OP,
  DATA_OFFSET,
} from "./futex.ts";
import { MemVfs, toAsyncVfs, ERRNO } from "./sync-vfs.ts";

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

  // Build a buffer the same way cb_spawn.c does: a leading NUL-terminated cwd
  // (#143) followed by the NUL-separated argv strings.
  function makeArgbuf(cwd, ...args) {
    const chunks = [cwd, ...args].map((a) => new TextEncoder().encode(a + "\0"));
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const buf = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      buf.set(c, off);
      off += c.length;
    }
    return buf;
  }

  test("encodeSpawn / decodeSpawn round-trips argv + cwd", () => {
    const v = mkViews();
    const args = ["ls", "-la", "/Home"];
    const argbuf = makeArgbuf("/Home/Documents", ...args);
    encodeSpawn(v, argbuf, args.length);
    expect(v.ctrl[0 + 1]).toBe(OP.SPAWN); // I_OP slot
    const { argv, cwd } = decodeSpawn(v);
    expect(argv).toEqual(args);
    expect(cwd).toBe("/Home/Documents");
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

describe("OP.FORK_* codec (pure, no worker — M6, #106 item 1)", () => {
  const mkViews = (dataBytes = 4096) => viewsOf(new ArrayBuffer(DATA_OFFSET + dataBytes));

  test("encodeFork / decodeFork round-trips an opaque block + bg flag", () => {
    const v = mkViews();
    const block = Uint8Array.from({ length: 64 }, (_, i) => (i * 7) & 0xff);
    encodeFork(v, OP.FORK_RUN, block, 1);
    expect(v.ctrl[1]).toBe(OP.FORK_RUN); // I_OP
    const { block: got, bg } = decodeFork(v);
    expect(got).toEqual(block);
    expect(bg).toBe(1);
  });

  test("encodeForkCaptureResult carries bytes + exit status; null = error", () => {
    const v = mkViews();
    encodeForkCaptureResult(v, { captured: enc("hello"), status: 7 });
    expect(v.ctrl[2]).toBe(0); // I_STATUS ok
    expect(v.ctrl[7]).toBe(5); // I_WROTE byte count
    expect(v.ctrl[6]).toBe(7); // I_ARG_LEN = exit status
    expect(dec(v.data.slice(0, 5))).toBe("hello");
    encodeForkCaptureResult(v, null);
    expect(v.ctrl[2]).toBe(1); // I_STATUS error
    expect(v.ctrl[7]).toBe(0);
  });

  test("decodeForkPipeline splits [nstages][len, block]* (the ash buffer)", () => {
    const v = mkViews();
    const b1 = enc("stage-one-block");
    const b2 = enc("b2");
    const buf = new Uint8Array(4 + 4 + b1.length + 4 + b2.length);
    const dv = new DataView(buf.buffer);
    dv.setInt32(0, 2, true);
    dv.setInt32(4, b1.length, true);
    buf.set(b1, 8);
    dv.setInt32(8 + b1.length, b2.length, true);
    buf.set(b2, 12 + b1.length);
    encodeFork(v, OP.FORK_PIPELINE, buf, 0);
    const { blocks, bg } = decodeForkPipeline(v);
    expect(blocks.length).toBe(2);
    expect(dec(blocks[0])).toBe("stage-one-block");
    expect(dec(blocks[1])).toBe("b2");
    expect(bg).toBe(0);
  });
});

describe("OP.SPAWN end-to-end (servicer + Worker + SAB)", () => {
  test("servicer calls spawn callback and returns exit code to worker", async () => {
    const sab = createSab(64 * 1024);
    const mem = MemVfs.from({ Home: { "a.txt": "hello" } });
    let spawnedArgv = null;
    let spawnedCwd = null;
    const servicer = createServicer(sab, toAsyncVfs(mem), {
      spawn: async (argv, cwd) => {
        spawnedArgv = argv;
        spawnedCwd = cwd;
        return 42; // mock exit code
      },
    });

    const worker = new Worker(new URL("./spawn.worker.fixture.ts", import.meta.url), {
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
    expect(spawnedCwd).toBe("/Home/Documents");
  }, 10000);
});

describe("OP.SPAWN_PIPELINE codec (pure, no worker)", () => {
  const mkViews = (dataBytes = 65536) => viewsOf(new ArrayBuffer(DATA_OFFSET + dataBytes));

  // Build the pipeline buffer format that cb_spawn_pipeline.c produces:
  //   [NUL-terminated cwd] (#143) [int32 LE nstages]
  //   [stage0: int32 LE argc, NUL-sep args] [stage1: ...] ...
  function makePipelineBuf(stages, cwd = "/Home") {
    const parts = [];
    function le32(n) {
      const b = new Uint8Array(4);
      b[0] = n & 0xff;
      b[1] = (n >> 8) & 0xff;
      b[2] = (n >> 16) & 0xff;
      b[3] = (n >> 24) & 0xff;
      return b;
    }
    function nulStr(s) {
      const enc = new TextEncoder();
      const b = new Uint8Array(s.length + 1);
      b.set(enc.encode(s));
      b[s.length] = 0;
      return b;
    }
    parts.push(nulStr(cwd)); // leading cwd field
    parts.push(le32(stages.length));
    for (const argv of stages) {
      parts.push(le32(argv.length));
      for (const a of argv) parts.push(nulStr(a));
    }
    const total = parts.reduce((n, p) => n + p.length, 0);
    const buf = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      buf.set(p, off);
      off += p.length;
    }
    return buf;
  }

  test("encodeSpawnPipeline / decodeSpawnPipeline round-trips 2-stage pipeline + cwd", () => {
    const v = mkViews();
    const stages = [
      ["ls", "-la", "/Home"],
      ["grep", "foo"],
    ];
    const buf = makePipelineBuf(stages, "/Home/Documents");
    encodeSpawnPipeline(v, buf, stages.length);
    expect(v.ctrl[1]).toBe(OP.SPAWN_PIPELINE); // I_OP slot
    const { stages: decoded, cwd } = decodeSpawnPipeline(v);
    expect(decoded).toEqual(stages);
    expect(cwd).toBe("/Home/Documents");
  });

  test("encodeSpawnPipeline / decodeSpawnPipeline round-trips 3-stage pipeline", () => {
    const v = mkViews();
    const stages = [
      ["cat", "file.txt"],
      ["grep", "-i", "hello"],
      ["wc", "-l"],
    ];
    const buf = makePipelineBuf(stages);
    encodeSpawnPipeline(v, buf, stages.length);
    const { stages: decoded } = decodeSpawnPipeline(v);
    expect(decoded).toEqual(stages);
  });

  test("over-capacity pipeline buffer throws EMSGSIZE", () => {
    const v = mkViews(8);
    const bigBuf = new Uint8Array(32);
    expect(() => encodeSpawnPipeline(v, bigBuf, 1)).toThrow(/EMSGSIZE/);
  });
});

describe("OP.SPAWN_PIPELINE end-to-end (servicer + Worker + SAB)", () => {
  test("servicer calls spawnPipeline callback and returns exit code to worker", async () => {
    const sab = createSab(64 * 1024);
    const mem = {
      stat: async () => null,
      list: async () => [],
      read: async () => new Uint8Array(0),
      write: async () => 0,
      truncate: async () => {},
      mkdir: async () => {},
      remove: async () => {},
    };
    let spawnedStages = null;
    let spawnedCwd = null;
    const servicer = createServicer(sab, mem, {
      spawnPipeline: async (stages, cwd) => {
        spawnedStages = stages;
        spawnedCwd = cwd;
        return 7; // mock exit code from last stage
      },
    });

    const worker = new Worker(new URL("./spawn-pipeline.worker.fixture.ts", import.meta.url), {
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

    expect(result.exitCode).toBe(7);
    expect(result.stages).toEqual([
      ["ls", "/Home"],
      ["grep", "foo"],
    ]);
    expect(spawnedStages).toEqual([
      ["ls", "/Home"],
      ["grep", "foo"],
    ]);
    expect(spawnedCwd).toBe("/Home/Documents");
  }, 10000);
});

describe("OP.GET_WINSIZE (servicer, no worker)", () => {
  // Drive the servicer directly: encode the request into the SAB, service it,
  // decode the response — no Atomics.wait involved on this side.
  const roundTrip = async (servicerOpts) => {
    const sab = createSab(256);
    const v = viewsOf(sab);
    const servicer = createServicer(sab, toAsyncVfs(new MemVfs()), servicerOpts);
    encodeRequest(v, OP.GET_WINSIZE, { argLen: 0 });
    await servicer.service();
    return decodeResponse(v).wrote;
  };

  test("returns the live size packed (cols<<16)|rows", async () => {
    let size = { cols: 120, rows: 40 };
    const packed = await roundTrip({ winsize: () => size });
    expect(packed >> 16).toBe(120);
    expect(packed & 0xffff).toBe(40);
  });

  test("returns 0 when the host has no winsize callback", async () => {
    expect(await roundTrip({})).toBe(0);
  });
});

describe("futex bridge end-to-end (real Worker + SAB + Atomics)", () => {
  test("a worker drives a live, lazy SyncVfs over the async backing", async () => {
    const sab = createSab(64 * 1024);
    const mem = MemVfs.from({ Home: { "a.txt": "alpha", "b.txt": "bravo", docs: {} } });
    const servicer = createServicer(sab, toAsyncVfs(mem));

    const worker = new Worker(new URL("./futex.worker.fixture.ts", import.meta.url), {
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

describe("OP.MOVE (servicer, no worker)", () => {
  // Drive the servicer directly: encode a MOVE (src in path, dst in the data
  // region), service it, read back the status.
  test("routes src/dst to vfs.move and returns ok", async () => {
    const sab = createSab(1024);
    const v = viewsOf(sab);
    const seen = [];
    const backing = {
      ...toAsyncVfs(new MemVfs()),
      move: async (src, dst) => {
        seen.push([src, dst]);
      },
    };
    const servicer = createServicer(sab, backing);
    const dst = enc("/b.tic");
    encodeRequest(v, OP.MOVE, { path: "/a.tic", argLen: dst.length, data: dst });
    await servicer.service();
    expect(decodeResponse(v).status).toBe(0);
    expect(seen).toEqual([["/a.tic", "/b.tic"]]);
  });

  test("a backing without move reports EPERM", async () => {
    const sab = createSab(1024);
    const v = viewsOf(sab);
    const servicer = createServicer(sab, toAsyncVfs(new MemVfs())); // MemVfs has no move
    const dst = enc("/b");
    encodeRequest(v, OP.MOVE, { path: "/a", argLen: dst.length, data: dst });
    await servicer.service();
    expect(decodeResponse(v).status).toBe(ERRNO.EPERM);
  });
});
