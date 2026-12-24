import type { ScenarioResult as FsResult } from "./futex.worker.fixture.ts";
import type { ScenarioResult as SpawnResult } from "./internal/wasi/spawn.worker.fixture.ts";
import type { ScenarioResult as PipelineResult } from "./internal/wasi/spawn-pipeline.worker.fixture.ts";
import type { NetHandlers } from "./futex.ts";
import { fixturePromise } from "../../std/testing/promise.ts";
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
  SyncVfsClient,
} from "./futex.ts";
import { MemVfs, toAsyncVfs, ERRNO } from "./internal/wasi/sync-vfs.ts";

function expectCode(fn: () => unknown, code: string) {
  let error: unknown;
  try {
    fn();
  } catch (caught) {
    error = caught;
  }
  expect(error).toMatchObject({ code });
}

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: AllowSharedBufferSource | null) => new TextDecoder().decode(b ?? undefined);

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
    expectCode(() => encodeRequest(v, OP.READ, { path: "x".repeat(64) }), "EMSGSIZE");
  });

  test("over-capacity response downgrades to EMSGSIZE", () => {
    const v = mkViews(8);
    encodeResponse(v, { bytes: enc("way too long for eight bytes") });
    expect(decodeResponse(v).status).toBe(ERRNO.EMSGSIZE);
  });
});

describe("OP.SPAWN codec (pure, no worker)", () => {
  const mkViews = (dataBytes = 4096) => viewsOf(new ArrayBuffer(DATA_OFFSET + dataBytes));

  // Build a buffer the same way yore_spawn.c does: a leading NUL-terminated cwd
  // (#143) followed by the NUL-separated argv strings.
  function makeArgbuf(cwd: string, ...args: string[]) {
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
    expectCode(() => encodeSpawn(v, bigBuf, 1), "EMSGSIZE");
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
    const spawned: { argv: string[] | null; cwd: string | null } = { argv: null, cwd: null };
    const servicer = createServicer(sab, toAsyncVfs(mem), {
      spawn: (argv, cwd) => {
        return fixturePromise(() => {
          spawned.argv = argv;
          spawned.cwd = cwd;
          return 42; // mock exit code
        });
      },
    });

    const worker = new Worker(new URL("./internal/wasi/spawn.worker.fixture.ts", import.meta.url), {
      type: "module",
    });

    const result = await new Promise<SpawnResult>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<"go" | { error: string } | { result: SpawnResult }>) => {
        if (e.data === "go") {
          servicer.service().catch(reject);
          return;
        }
        if ("error" in e.data) reject(new Error(e.data.error));
        if ("result" in e.data) resolve(e.data.result);
      };
      worker.onerror = (e) => {
        reject(e.error instanceof Error ? e.error : new Error(e.message, { cause: e.error }));
      };
      worker.postMessage({ sab, home: "/Home" });
      worker.postMessage("run");
    });
    worker.terminate();

    expect(result.exitCode).toBe(42);
    expect(result.argv).toEqual(["grep", "-r", "pattern", "/Home"]);
    expect(spawned.argv).toEqual(["grep", "-r", "pattern", "/Home"]);
    expect(spawned.cwd).toBe("/Home/Documents");
  }, 10000);
});

describe("OP.SPAWN_PIPELINE codec (pure, no worker)", () => {
  const mkViews = (dataBytes = 65536) => viewsOf(new ArrayBuffer(DATA_OFFSET + dataBytes));

  // Build the pipeline buffer format that yore_spawn_pipeline.c produces:
  //   [NUL-terminated cwd] (#143) [int32 LE nstages]
  //   [stage0: int32 LE argc, NUL-sep args] [stage1: ...] ...
  function makePipelineBuf(stages: string[][], cwd = "/Home") {
    const parts = [];
    function le32(n: number) {
      const b = new Uint8Array(4);
      b[0] = n & 0xff;
      b[1] = (n >> 8) & 0xff;
      b[2] = (n >> 16) & 0xff;
      b[3] = (n >> 24) & 0xff;
      return b;
    }
    function nulStr(s: string) {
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
    expectCode(() => encodeSpawnPipeline(v, bigBuf, 1), "EMSGSIZE");
  });
});

describe("OP.SPAWN_PIPELINE end-to-end (servicer + Worker + SAB)", () => {
  test("servicer calls spawnPipeline callback and returns exit code to worker", async () => {
    const sab = createSab(64 * 1024);
    const mem = {
      stat: () => fixturePromise(() => null),
      list: () => fixturePromise(() => []),
      read: () => fixturePromise(() => new Uint8Array(0)),
      write: () => fixturePromise(() => 0),
      truncate: () => fixturePromise(() => {}),
      mkdir: () => fixturePromise(() => {}),
      remove: () => fixturePromise(() => {}),
    };
    const spawned: { stages: string[][] | null; cwd: string | null } = { stages: null, cwd: null };
    const servicer = createServicer(sab, mem, {
      spawnPipeline: (stages, cwd) => {
        return fixturePromise(() => {
          spawned.stages = stages;
          spawned.cwd = cwd;
          return 7; // mock exit code from last stage
        });
      },
    });

    const worker = new Worker(
      new URL("./internal/wasi/spawn-pipeline.worker.fixture.ts", import.meta.url),
      {
        type: "module",
      },
    );

    const result = await new Promise<PipelineResult>((resolve, reject) => {
      worker.onmessage = (
        e: MessageEvent<"go" | { error: string } | { result: PipelineResult }>,
      ) => {
        if (e.data === "go") {
          servicer.service().catch(reject);
          return;
        }
        if ("error" in e.data) reject(new Error(e.data.error));
        if ("result" in e.data) resolve(e.data.result);
      };
      worker.onerror = (e) => {
        reject(e.error instanceof Error ? e.error : new Error(e.message, { cause: e.error }));
      };
      worker.postMessage({ sab, home: "/Home" });
      worker.postMessage("run");
    });
    worker.terminate();

    expect(result.exitCode).toBe(7);
    expect(result.stages).toEqual([
      ["ls", "/Home"],
      ["grep", "foo"],
    ]);
    expect(spawned.stages).toEqual([
      ["ls", "/Home"],
      ["grep", "foo"],
    ]);
    expect(spawned.cwd).toBe("/Home/Documents");
  }, 10000);
});

describe("OP.GET_WINSIZE (servicer, no worker)", () => {
  // Drive the servicer directly: encode the request into the SAB, service it,
  // decode the response — no Atomics.wait involved on this side.
  const roundTrip = async (servicerOpts: Parameters<typeof createServicer>[2]) => {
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

describe("OP.THROW_AWAY and OP.MAY_REPLACE (servicer, no worker)", () => {
  const answer = async (
    op: number,
    vfs: Parameters<typeof createServicer>[1],
    opts: Parameters<typeof createServicer>[2] = {},
  ) => {
    const sab = createSab(256);
    const v = viewsOf(sab);
    encodeRequest(v, op, { path: "/a/b.txt" });
    await createServicer(sab, vfs, opts).service();
    return decodeResponse(v);
  };

  test("an item goes to the Trash where the files have one", async () => {
    const thrown: string[] = [];
    const files = {
      ...toAsyncVfs(new MemVfs()),
      throwAway: (path: string) => Promise.resolve(void thrown.push(path)),
    };
    expect((await answer(OP.THROW_AWAY, files)).status).toBe(0);
    expect(thrown).toEqual(["/a/b.txt"]);
    const none = await answer(OP.THROW_AWAY, toAsyncVfs(new MemVfs()));
    expect(none.status).toBe(ERRNO.ENOSYS);
  });

  test("the user's answer comes back, and no answer is none", async () => {
    const files = toAsyncVfs(new MemVfs());
    for (const [index, said] of (["no", "yes", "all"] as const).entries()) {
      const mayReplace = () => Promise.resolve(said);
      expect((await answer(OP.MAY_REPLACE, files, { mayReplace })).wrote).toBe(index);
    }
    expect((await answer(OP.MAY_REPLACE, files)).status).toBe(ERRNO.ENOSYS);
  });
});

describe("OP.SOCK_* / OP.RESOLVE (servicer marshalling, no worker)", () => {
  // Drive the servicer directly with a spy `net` handler: encode the SAB
  // request the SyncVfsClient would, service it, and assert both the response
  // slots AND the args the handler saw. Proves the futex net wire layer; the
  // socket-table logic itself is net-bridge.test.ts.
  function mkServicer(partial: Partial<NetHandlers> | undefined) {
    const unexpected = (): never => {
      throw new Error("Unexpected network fixture operation");
    };
    const net: NetHandlers | undefined = partial
      ? {
          connect: unexpected,
          send: unexpected,
          recv: unexpected,
          close: unexpected,
          poll: unexpected,
          resolve: unexpected,
          ...partial,
        }
      : undefined;
    const sab = createSab(4096);
    const v = viewsOf(sab);
    const servicer = createServicer(sab, toAsyncVfs(new MemVfs()), { net });
    return { v, servicer };
  }

  test("SOCK_CONNECT passes fd/host/port and returns the handler's code", async () => {
    const seen: { fd?: number; host?: string; port?: number } = {};
    const { v, servicer } = mkServicer({
      connect: (fd, host, port) =>
        fixturePromise(() => ((seen.fd = fd), (seen.host = host), (seen.port = port), 0)),
    });
    encodeRequest(v, OP.SOCK_CONNECT, { path: "example.com", offset: 0x40000001, argLen: 443 });
    await servicer.service();
    expect(seen).toEqual({ fd: 0x40000001, host: "example.com", port: 443 });
    expect(decodeSpawnResult(v)).toBe(0);
  });

  test("SOCK_SEND carries the payload and returns the byte count", async () => {
    let got: string | undefined;
    const { v, servicer } = mkServicer({
      send: (_fd, bytes) => fixturePromise(() => ((got = dec(bytes)), bytes.length)),
    });
    encodeRequest(v, OP.SOCK_SEND, { offset: 7, argLen: 3, data: enc("abc") });
    await servicer.service();
    expect(got).toBe("abc");
    expect(decodeSpawnResult(v)).toBe(3);
  });

  test("SOCK_RECV returns bytes in the data region + count in wrote", async () => {
    const { v, servicer } = mkServicer({
      recv: (_fd, _max, nonblock) =>
        fixturePromise(() => ({
          bytes: enc(nonblock ? "NB" : "hello"),
          status: nonblock ? 2 : 5,
        })),
    });
    encodeRequest(v, OP.SOCK_RECV, { offset: 2, argLen: 100 });
    v.ctrl[7] = 0; // I_WROTE request-side nonblock flag = blocking
    await servicer.service();
    const res = decodeResponse(v);
    expect(res.wrote).toBe(5);
    expect(dec(res.bytes)).toBe("hello");
  });

  test("SOCK_RECV EOF is wrote=0 with no bytes", async () => {
    const { v, servicer } = mkServicer({
      recv: () => fixturePromise(() => ({ bytes: new Uint8Array(0), status: 0 })),
    });
    encodeRequest(v, OP.SOCK_RECV, { offset: 2, argLen: 100 });
    await servicer.service();
    expect(decodeResponse(v).wrote).toBe(0);
  });

  test("SOCK_POLL returns the handler's bitmask", async () => {
    const { v, servicer } = mkServicer({
      poll: (_fd, ms) => fixturePromise(() => (ms >= 0 ? 1 : 0)),
    });
    encodeRequest(v, OP.SOCK_POLL, { offset: 3, argLen: 500 });
    await servicer.service();
    expect(decodeSpawnResult(v)).toBe(1);
  });

  test("RESOLVE returns the dotted IP in the data region", async () => {
    const { v, servicer } = mkServicer({
      resolve: (host) => fixturePromise(() => (host === "example.com" ? "93.184.216.34" : null)),
    });
    encodeRequest(v, OP.RESOLVE, { path: "example.com" });
    await servicer.service();
    const res = decodeResponse(v);
    expect(res.wrote).toBe(0);
    expect(dec(res.bytes)).toBe("93.184.216.34");
  });

  test("net ops without a handler fail closed (negative, not a hang)", async () => {
    const { v, servicer } = mkServicer(undefined);
    encodeRequest(v, OP.SOCK_CONNECT, { path: "h", offset: 1, argLen: 80 });
    await servicer.service();
    expect(decodeSpawnResult(v)).toBeLessThan(0); // -ENOSYS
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

    const result = await new Promise<FsResult>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<"go" | { error: string } | { result: FsResult }>) => {
        if (e.data === "go") {
          servicer.service().catch(reject);
          return;
        }
        if ("error" in e.data) reject(new Error(e.data.error));
        if ("result" in e.data) resolve(e.data.result);
      };
      worker.onerror = (e) => {
        reject(e.error instanceof Error ? e.error : new Error(e.message, { cause: e.error }));
      };
      worker.postMessage({ sab, home: "/Home" });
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

describe("SyncVfsClient.write", () => {
  test("a write larger than one round leaves room for the path in each", () => {
    // A guest write can be any size; one round carries the path and the data
    // in the same region. Executor's first boot wrote its System resource fork
    // in capacity-sized chunks, and every one failed EMSGSIZE by the path's
    // length: the System file was empty and the Mac never started.
    const client = new SyncVfsClient(createSab(64), { onGo: () => {} });
    expect(client.capacity).toBe(64);
    const rounds: Array<{ path?: string; offset?: number; argLen?: number }> = [];
    Reflect.set(
      client,
      "_round",
      (_op: number, args: { path?: string; offset?: number; argLen?: number }) => {
        const v = viewsOf(createSab(64));
        encodeRequest(v, OP.WRITE, args);
        rounds.push({ path: args.path, offset: args.offset, argLen: args.argLen });
        return { status: 0, wrote: args.argLen ?? 0, bytes: new Uint8Array(0) };
      },
    );
    const path = "/System Folder/%System"; // 22 bytes
    expect(client.write(path, 100, new Uint8Array(100))).toBe(100);
    expect(rounds).toEqual([
      { path, offset: 100, argLen: 42 },
      { path, offset: 142, argLen: 42 },
      { path, offset: 184, argLen: 16 },
    ]);
    expectCode(() => client.write("x".repeat(64), 0, new Uint8Array(1)), "EMSGSIZE");
  });
});

describe("SyncVfsClient rounds", () => {
  test("a wake before the servicer answers is not the answer", () => {
    // Atomics.wait returns on any notify of the turn slot. On iOS one came
    // with the turn still the servicer's, and the client decoded its own
    // request path as the reply. A servicer that notifies first and answers
    // later must still be read only once it has answered.
    const sab = createSab(256);
    const servicer = new Worker(
      URL.createObjectURL(
        new Blob(
          [
            `onmessage = ({ data: sab }) => {
               const ctrl = new Int32Array(sab, 0, ${String(DATA_OFFSET / 4)});
               const data = new Uint8Array(sab, ${String(DATA_OFFSET)});
               while (Atomics.load(ctrl, 0) !== 1) Atomics.wait(ctrl, 0, 0, 5);
               setTimeout(() => {
                 Atomics.notify(ctrl, 0); // a wake, not an answer
                 setTimeout(() => {
                   const reply = new TextEncoder().encode('{"type":"file","size":3}');
                   data.set(reply);
                   ctrl[2] = 0;
                   ctrl[4] = reply.length;
                   Atomics.store(ctrl, 0, 0);
                   Atomics.notify(ctrl, 0);
                 }, 40);
               }, 40);
             };`,
          ],
          { type: "application/javascript" },
        ),
      ),
    );
    servicer.postMessage(sab);
    try {
      const client = new SyncVfsClient(sab, { onGo: () => {} });
      expect(client.stat("/System Folder/System")).toEqual({ type: "file", size: 3 });
      expect(client.lastRound?.earlyWakes).toBe(1);
    } finally {
      servicer.terminate();
    }
  });
});

describe("OP.MOVE (servicer, no worker)", () => {
  // Drive the servicer directly: encode a MOVE (src in path, dst in the data
  // region), service it, read back the status.
  test("routes src/dst to vfs.move and returns ok", async () => {
    const sab = createSab(1024);
    const v = viewsOf(sab);
    const seen: string[][] = [];
    const backing = {
      ...toAsyncVfs(new MemVfs()),
      move: (src: string, dst: string) => {
        return fixturePromise(() => {
          seen.push([src, dst]);
        });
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
    const servicer = createServicer(sab, { ...toAsyncVfs(new MemVfs()), move: undefined });
    const dst = enc("/b");
    encodeRequest(v, OP.MOVE, { path: "/a", argLen: dst.length, data: dst });
    await servicer.service();
    expect(decodeResponse(v).status).toBe(ERRNO.EPERM);
  });
});
