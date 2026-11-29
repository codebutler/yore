// Tests for the Machines virtio-9p pc-VFS bridge (#428-B) —
// apps/machines/backends/v86-9p-bridge.js — driven end-to-end through the
// same interfaces the real deployment uses: the WORKER side is simulated as
// v86's pluggable `filesystem.handle9p` device shape (an id-keyed pending map,
// exactly what v86-worker.js builds), the HOST side is the real
// createNinePBridge over a REAL createNinePServer + MemVfs. The two
// postMessage directions are modeled as direct calls, so the whole
// T-message → server → R-message round-trip runs headless.
import { test, expect, describe } from "bun:test";
import assert from "node:assert/strict";
import { required } from "../../../sdk/std/testing/required.ts";
import { createNinePBridge } from "./v86-9p-bridge.ts";
import {
  createNinePServer,
  type NinePVfs,
} from "../../../vendor/linux-wasm/runtime/ninep/server.ts";
import { MemVfs } from "../../../vendor/linux-wasm/runtime/ninep/mem-vfs.ts";
import { createWriter } from "../../../sdk/system/files/internal/open-write.ts";
import {
  encode,
  decode,
  P9,
  NOTAG,
  NOFID,
} from "../../../vendor/linux-wasm/runtime/ninep/protocol.ts";

type Bridge = ReturnType<typeof createNinePBridge>;
type Server = Parameters<typeof createNinePBridge>[0]["server"];

async function makeServer() {
  const vfs: MemVfs & Pick<NinePVfs, "openWrite"> = new MemVfs();
  vfs.openWrite = async (path: string, opts: Parameters<typeof createWriter>[2] = {}) =>
    createWriter(
      path,
      {
        async load() {
          if (!(await vfs.stat(path))) return null;
          const blob = await vfs.readBlob(path);
          return { parts: [blob], mime: blob.type };
        },
        async save(parts, meta) {
          await vfs.write(path, {
            type: "file",
            blob: new Blob(parts, meta.mime ? { type: meta.mime } : undefined),
            size: meta.size,
          });
        },
      },
      opts,
    );
  await vfs.mkdir("/Docs");
  await vfs.write("/Docs/hi.txt", { body: "hello 9p over virtio" });
  return createNinePServer({ vfs, msize: 65536 });
}

/** The worker half in miniature: v86-worker.js's handle9p + pending map. */
function makeWorkerSide(bridge: Bridge) {
  const pending = new Map<number, (bytes: Uint8Array) => void>();
  let seq = 0;
  return {
    // What v86's jd device would call with a raw T-message frame; resolves
    // with the R-message frame the way the device's `reply` callback gets it.
    send(tBytes: Uint8Array) {
      return new Promise<Uint8Array>((resolve, reject) => {
        const id = ++seq;
        pending.set(id, resolve);
        // host side: "9p-request" → bridge; bridge's postReply is our "9p-reply"
        bridge.handleRequest(id, tBytes).catch(reject);
      });
    },
    deliver(id: number, bytes: Uint8Array) {
      const reply = pending.get(id);
      pending.delete(id);
      reply?.(bytes);
    },
    pending,
  };
}

function wire(server: Server, cid: number) {
  let worker: ReturnType<typeof makeWorkerSide>;
  const bridge = createNinePBridge({
    server,
    cid,
    postReply: (id, bytes) => {
      worker.deliver(id, bytes);
    },
    onError: () => {},
  });
  worker = makeWorkerSide(bridge);
  return { bridge, worker };
}

function writeReplyCount(bytes: Uint8Array): number {
  const reply = decode(bytes);
  assert(reply.type === P9.Rwrite);
  return reply.count;
}

const attachMsgs = (fid: number): Parameters<typeof encode>[0][] => [
  { type: P9.Tversion, tag: NOTAG, msize: 65536, version: "9P2000.L" },
  { type: P9.Tattach, tag: 1, fid, afid: NOFID, uname: "root", aname: "/", n_uname: 0 },
];

describe("v86 virtio-9p bridge", () => {
  test("version/attach/walk/open/read round-trip through the handle9p shape", async () => {
    const server = await makeServer();
    const { worker } = wire(server, 41);

    for (const m of attachMsgs(1)) {
      const r = decode(await worker.send(encode(m)));
      expect(r.type).toBe(m.type + 1); // R-message pairs its T-message
    }

    // walk to /Docs/hi.txt
    let r = decode(
      await worker.send(
        encode({ type: P9.Twalk, tag: 2, fid: 1, newfid: 2, wnames: ["Docs", "hi.txt"] }),
      ),
    );
    expect(r.type).toBe(P9.Twalk + 1);
    assert(r.type === P9.Rwalk);
    expect(r.qids.length).toBe(2);

    // open + read the content back
    r = decode(await worker.send(encode({ type: P9.Tlopen, tag: 3, fid: 2, flags: 0 })));
    expect(r.type).toBe(P9.Tlopen + 1);
    r = decode(
      await worker.send(encode({ type: P9.Tread, tag: 4, fid: 2, offset: 0n, count: 4096 })),
    );
    expect(r.type).toBe(P9.Tread + 1);
    assert(r.type === P9.Rread);
    expect(new TextDecoder().decode(r.data)).toBe("hello 9p over virtio");
  });

  test("deferred writers on the same path preserve sequential cross-fid writes", async () => {
    const vfs: MemVfs & Pick<NinePVfs, "openWrite"> = new MemVfs();
    vfs.openWrite = async (path: string, opts: Parameters<typeof createWriter>[2] = {}) =>
      createWriter(
        path,
        {
          async load() {
            if (!(await vfs.stat(path))) return null;
            return { parts: [await vfs.readBlob(path)] };
          },
          async save(parts, meta) {
            await vfs.write(path, {
              type: "file",
              blob: new Blob(parts),
              size: meta.size,
            });
          },
        },
        opts,
      );
    await vfs.mkdir("/Docs");
    await vfs.write("/Docs/shared.bin", { type: "file", blob: new Blob([]), size: 0 });
    const { worker } = wire(createNinePServer({ vfs, msize: 65536 }), 44);

    for (const m of attachMsgs(1))
      expect(decode(await worker.send(encode(m))).type).toBe(m.type + 1);
    for (const [tag, fid] of [
      [2, 2],
      [3, 3],
    ] as const) {
      const walked = decode(
        await worker.send(
          encode({
            type: P9.Twalk,
            tag,
            fid: 1,
            newfid: fid,
            wnames: ["Docs", "shared.bin"],
          }),
        ),
      );
      expect(walked.type).toBe(P9.Rwalk);
      expect(
        decode(await worker.send(encode({ type: P9.Tlopen, tag: tag + 10, fid, flags: 0 }))).type,
      ).toBe(P9.Rlopen);
    }

    const abc = new TextEncoder().encode("abc");
    const def = new TextEncoder().encode("def");
    expect(
      writeReplyCount(
        await worker.send(encode({ type: P9.Twrite, tag: 20, fid: 2, offset: 0n, data: abc })),
      ),
    ).toBe(3);
    expect(
      writeReplyCount(
        await worker.send(encode({ type: P9.Twrite, tag: 21, fid: 3, offset: 3n, data: def })),
      ),
    ).toBe(3);
    await worker.send(encode({ type: P9.Tclunk, tag: 22, fid: 2 }));
    await worker.send(encode({ type: P9.Tclunk, tag: 23, fid: 3 }));

    expect(await (await vfs.readBlob("/Docs/shared.bin")).text()).toBe("abcdef");
  });

  test("out-of-order async replies route to the right request ids", async () => {
    const server = await makeServer();
    // Delay the FIRST handled request so its reply lands after the second's —
    // the id-keyed pending map (not arrival order) must route both correctly.
    let delayed = false;
    const slowFirst = {
      async handle(bytes: Uint8Array, cid: number) {
        const reply = await server.handle(bytes, cid);
        if (!delayed) {
          delayed = true;
          await new Promise<void>((r) => {
            setTimeout(r, 30);
          });
        }
        return reply;
      },
    };
    const { worker } = wire(slowFirst, 42);

    // Two concurrent Tversions (version is stateless — same expected reply).
    const t = encode({ type: P9.Tversion, tag: NOTAG, msize: 65536, version: "9P2000.L" });
    const [a, b] = await Promise.all([worker.send(t), worker.send(t)]);
    expect(decode(a).type).toBe(P9.Tversion + 1);
    expect(decode(b).type).toBe(P9.Tversion + 1);
    expect(worker.pending.size).toBe(0);
  });

  test("cid isolation: same fid numbers on two bridges don't cross-talk", async () => {
    const server = await makeServer();
    const a = wire(server, 51).worker; // ← distinct cids, as allocCid() gives
    const b = wire(server, 52).worker;

    for (const w of [a, b]) for (const m of attachMsgs(1)) await w.send(encode(m)); // both attach as fid 1

    // Clunk fid 1 on A; B's fid 1 must still walk fine.
    let r = decode(await a.send(encode({ type: P9.Tclunk, tag: 5, fid: 1 })));
    expect(r.type).toBe(P9.Tclunk + 1);
    r = decode(
      await b.send(encode({ type: P9.Twalk, tag: 6, fid: 1, newfid: 2, wnames: ["Docs"] })),
    );
    expect(r.type).toBe(P9.Twalk + 1);
    // ...and A's clunked fid is really gone (Rlerror, not Rwalk).
    r = decode(
      await a.send(encode({ type: P9.Twalk, tag: 7, fid: 1, newfid: 3, wnames: ["Docs"] })),
    );
    expect(r.type).toBe(P9.Rlerror);
  });

  test("close() drops late replies instead of posting to a dead worker", async () => {
    const server = await makeServer();
    let posted = 0;
    const gate: { release?: () => void } = {};
    const gated = {
      async handle(bytes: Uint8Array, cid: number) {
        const reply = await server.handle(bytes, cid);
        await new Promise<void>((r) => {
          gate.release = r;
        });
        return reply;
      },
    };
    const bridge = createNinePBridge({
      server: gated,
      cid: 60,
      postReply: () => posted++,
      onError: () => {},
    });
    const p = bridge.handleRequest(
      1,
      encode({ type: P9.Tversion, tag: NOTAG, msize: 65536, version: "9P2000.L" }),
    );
    // The gate is armed a few microtasks in (after the real handle resolves).
    while (!gate.release)
      await new Promise<void>((r) => {
        setTimeout(r, 1);
      });
    bridge.close(); // VM shut down while the request was in flight
    required(gate.release, "Server reply gate must be armed")();
    await p;
    expect(posted).toBe(0);
  });

  test("a server.handle throw is contained (no reply, no rejection)", async () => {
    const errors: unknown[][] = [];
    const bridge = createNinePBridge({
      server: {
        handle() {
          throw new Error("protocol-level boom");
        },
      },
      cid: 61,
      postReply: () => {
        throw new Error("must not reply");
      },
      onError: (...a) => errors.push(a),
    });
    await bridge.handleRequest(1, new Uint8Array([1, 2, 3]));
    expect(errors.length).toBe(1);
  });
});
