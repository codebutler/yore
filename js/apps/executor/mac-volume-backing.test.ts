// @ts-nocheck
// Tests for the sidecar-aware /mac backing (#660 Strategy B). Two layers:
//   • the backing driven directly (plain passthrough + .finf/.rsrc synthesis,
//     read-your-write, and the debounced fold into record xattrs/forks), and
//   • the backing behind the REAL futex transport (createServicer + a driven
//     SAB), proving it plugs into the same servicer the guest pthread will use.
import { test, expect, describe } from "bun:test";
import { macVolumeBacking } from "./mac-volume-backing.ts";
import { createMacVolumeServicer } from "./mac-volume-servicer.ts";
import {
  createSab,
  viewsOf,
  encodeRequest,
  decodeResponse,
  createServicer,
  OP,
  DATA_OFFSET,
} from "../../../sdk/system/kernel/futex.ts";
import {
  encodeFInfo,
  decodeFInfo,
} from "../../../sdk/system/files/internal/plugins/classic-mac/basilisk-sidecars.ts";

const enc = (s) => new TextEncoder().encode(s);
const dec = (b) => new TextDecoder().decode(b);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A tiny absolute-path in-memory VFS with the Mac-xattr + fork fields the
// backing reads, and the stat/list/readBlob/write/patch/mkdir/remove/move/
// subscribe surface it drives.
function makeVfs(seed = {}) {
  const store = new Map(); // absolute path -> record
  const subs = [];
  const parent = (p) => p.slice(0, p.lastIndexOf("/")) || "/";
  const name = (p) => p.slice(p.lastIndexOf("/") + 1);
  for (const [path, rec] of Object.entries(seed)) store.set(path, rec);
  const notify = (path) => {
    for (const cb of subs) cb({ path });
  };
  return {
    _store: store,
    async stat(path) {
      const r = store.get(path);
      if (!r) return null;
      return {
        type: r.type,
        size: r.bytes?.length ?? 0,
        macType: r.macType,
        macCreator: r.macCreator,
        finderFlags: r.finderFlags,
        forks: r.forks ?? null,
      };
    },
    async list(path) {
      const out = [];
      for (const [p, r] of store)
        if (parent(p) === path)
          out.push({
            name: name(p),
            type: r.type,
            size: r.bytes?.length ?? 0,
            macType: r.macType,
            macCreator: r.macCreator,
            finderFlags: r.finderFlags,
            forks: r.forks ?? null,
          });
      return out;
    },
    async readBlob(path) {
      const r = store.get(path);
      if (!r || r.type !== "file") throw new Error("ENOENT: " + path);
      return new Blob([r.bytes ?? new Uint8Array(0)]);
    },
    async write(path, record) {
      const bytes = new Uint8Array(await record.blob.arrayBuffer());
      const prev = store.get(path) ?? {};
      store.set(path, { ...prev, type: "file", bytes });
      notify(path);
    },
    async patch(path, fields) {
      const prev = store.get(path);
      if (!prev) return;
      const next = { ...prev };
      if ("forks" in fields) next.forks = fields.forks ?? undefined;
      if ("macType" in fields) next.macType = fields.macType;
      if ("macCreator" in fields) next.macCreator = fields.macCreator;
      if ("finderFlags" in fields) next.finderFlags = fields.finderFlags;
      store.set(path, next);
      notify(path);
    },
    async mkdir(path) {
      store.set(path, { type: "folder" });
      notify(path);
    },
    async remove(path) {
      store.delete(path);
      notify(path);
    },
    async move(src, dst) {
      const r = store.get(src);
      if (r) {
        store.delete(src);
        store.set(dst, r);
      }
      notify(dst);
    },
    subscribe(prefix, cb) {
      subs.push(cb);
      return () => {
        const i = subs.indexOf(cb);
        if (i >= 0) subs.splice(i, 1);
      };
    },
  };
}

describe("macVolumeBacking — plain passthrough", () => {
  test("write + read + list ordinary files under /mac", async () => {
    const vfs = makeVfs({ "/mac": { type: "folder" } });
    const b = macVolumeBacking(vfs, "/mac");
    expect(await b.write("doc.txt", 0, enc("hello"))).toBe(5);
    expect(dec(await b.read("doc.txt", 0))).toBe("hello");
    const names = (await b.list("/")).map((e) => e.name);
    expect(names).toContain("doc.txt");
  });
});

describe("macVolumeBacking — sidecar synthesis (read side)", () => {
  const seed = () => ({
    "/mac": { type: "folder" },
    "/mac/App": {
      type: "file",
      bytes: enc("data-fork"),
      macType: "APPL",
      macCreator: "TEST",
      finderFlags: 0x4000,
      forks: { rsrc: new Blob([enc("RESOURCE-FORK")]) },
    },
    "/mac/Plain": { type: "file", bytes: enc("x") }, // no xattrs, no fork
  });

  test(".finf/<Name> synthesizes a 16-byte FInfo from the record", async () => {
    const b = macVolumeBacking(makeVfs(seed()), "/mac");
    expect(await b.stat(".finf/App")).toEqual({ type: "file", size: 16 });
    const info = decodeFInfo(await b.read(".finf/App", 0));
    expect(info).toEqual({ macType: "APPL", macCreator: "TEST", finderFlags: 0x4000 });
  });

  test(".rsrc/<Name> synthesizes the resource fork bytes", async () => {
    const b = macVolumeBacking(makeVfs(seed()), "/mac");
    expect(await b.stat(".rsrc/App")).toEqual({ type: "file", size: 13 });
    expect(dec(await b.read(".rsrc/App", 0))).toBe("RESOURCE-FORK");
  });

  test("range read of a sidecar honors offset + length", async () => {
    const b = macVolumeBacking(makeVfs(seed()), "/mac");
    expect(dec(await b.read(".rsrc/App", 9, 4))).toBe("FORK");
  });

  test("records with no xattr/fork expose no sidecar (ENOENT-shaped null)", async () => {
    const b = macVolumeBacking(makeVfs(seed()), "/mac");
    expect(await b.stat(".finf/Plain")).toBeNull();
    expect(await b.stat(".rsrc/Plain")).toBeNull();
    expect(await b.stat(".rsrc/Missing")).toBeNull();
  });

  test("a plain dir listing injects .rsrc/.finf when a child bears them", async () => {
    const b = macVolumeBacking(makeVfs(seed()), "/mac");
    const names = (await b.list("/")).map((e) => e.name).sort();
    expect(names).toContain(".rsrc");
    expect(names).toContain(".finf");
    expect(names).toContain("App");
    expect(names).toContain("Plain");
  });

  test("the helper dirs stat as dirs and list only bearing children", async () => {
    const b = macVolumeBacking(makeVfs(seed()), "/mac");
    expect(await b.stat(".rsrc")).toEqual({ type: "dir", size: 0 });
    expect((await b.list(".rsrc")).map((e) => e.name)).toEqual(["App"]);
    expect((await b.list(".finf")).map((e) => e.name)).toEqual(["App"]);
  });
});

describe("macVolumeBacking — sidecar fold (write side, debounced)", () => {
  test("writing .finf folds type/creator/flags into the record", async () => {
    const vfs = makeVfs({
      "/mac": { type: "folder" },
      "/mac/File": { type: "file", bytes: enc("d") },
    });
    const b = macVolumeBacking(vfs, "/mac");
    await b.write(
      ".finf/File",
      0,
      encodeFInfo({ macType: "TEXT", macCreator: "ttxt", finderFlags: 1 }),
    );
    // Read-your-write is immediate (pending accumulator), fold is debounced.
    const info = decodeFInfo(await b.read(".finf/File", 0));
    expect(info).toEqual({ macType: "TEXT", macCreator: "ttxt", finderFlags: 1 });
    await sleep(350);
    const rec = vfs._store.get("/mac/File");
    expect([rec.macType, rec.macCreator, rec.finderFlags]).toEqual(["TEXT", "ttxt", 1]);
  });

  test("writing .rsrc folds the fork bytes into the record", async () => {
    const vfs = makeVfs({
      "/mac": { type: "folder" },
      "/mac/File": { type: "file", bytes: enc("d") },
    });
    const b = macVolumeBacking(vfs, "/mac");
    await b.write(".rsrc/File", 0, enc("NEW-FORK"));
    expect(dec(await b.read(".rsrc/File", 0))).toBe("NEW-FORK"); // pending
    await sleep(350);
    const rsrc = vfs._store.get("/mac/File").forks?.rsrc;
    expect(rsrc).toBeInstanceOf(Blob);
    expect(dec(new Uint8Array(await rsrc.arrayBuffer()))).toBe("NEW-FORK");
  });

  test("a chunked fork write coalesces into ONE fold (one patch)", async () => {
    const vfs = makeVfs({
      "/mac": { type: "folder" },
      "/mac/File": { type: "file", bytes: enc("d") },
    });
    let patches = 0;
    const origPatch = vfs.patch.bind(vfs);
    vfs.patch = async (p, f) => {
      patches++;
      return origPatch(p, f);
    };
    const b = macVolumeBacking(vfs, "/mac");
    await b.write(".rsrc/File", 0, enc("AAAA"));
    await b.write(".rsrc/File", 4, enc("BBBB"));
    await b.write(".rsrc/File", 8, enc("CCCC"));
    await sleep(350);
    expect(patches).toBe(1);
    const rsrc = vfs._store.get("/mac/File").forks?.rsrc;
    expect(dec(new Uint8Array(await rsrc.arrayBuffer()))).toBe("AAAABBBBCCCC");
  });

  test("removing .rsrc clears the fork on the owning record", async () => {
    const vfs = makeVfs({
      "/mac": { type: "folder" },
      "/mac/File": { type: "file", bytes: enc("d"), forks: { rsrc: new Blob([enc("OLD")]) } },
    });
    const b = macVolumeBacking(vfs, "/mac");
    await b.remove(".rsrc/File");
    await sleep(350);
    expect(vfs._store.get("/mac/File").forks).toBeFalsy();
  });

  test("truncate of a sidecar shrinks the folded fork", async () => {
    const vfs = makeVfs({
      "/mac": { type: "folder" },
      "/mac/File": { type: "file", bytes: enc("d"), forks: { rsrc: new Blob([enc("ABCDEFGH")]) } },
    });
    const b = macVolumeBacking(vfs, "/mac");
    await b.truncate(".rsrc/File", 3);
    await sleep(350);
    const rsrc = vfs._store.get("/mac/File").forks?.rsrc;
    expect(dec(new Uint8Array(await rsrc.arrayBuffer()))).toBe("ABC");
  });
});

describe("macVolumeBacking — through the real futex servicer", () => {
  // Drive the backing behind createServicer over a driven SAB (no waitAsync on
  // this side — encode request, service, decode response), the exact shape the
  // guest pthread's pc_vfs client will use.
  async function round(backing, op, args) {
    const sab = createSab(64 * 1024);
    const v = viewsOf(sab);
    const servicer = createServicer(sab, backing);
    encodeRequest(v, op, args);
    await servicer.service();
    return { v, res: decodeResponse(v) };
  }

  test("STAT of a synthesized .finf sidecar returns its JSON over the wire", async () => {
    const backing = macVolumeBacking(
      makeVfs({
        "/mac": { type: "folder" },
        "/mac/App": {
          type: "file",
          bytes: enc("d"),
          macType: "APPL",
          macCreator: "TEST",
          finderFlags: 0,
        },
      }),
      "/mac",
    );
    const { res } = await round(backing, OP.STAT, { path: ".finf/App" });
    expect(res.status).toBe(0);
    expect(JSON.parse(dec(res.bytes))).toEqual({ type: "file", size: 16 });
  });

  test("READ of a synthesized .rsrc sidecar returns the fork bytes over the wire", async () => {
    const backing = macVolumeBacking(
      makeVfs({
        "/mac": { type: "folder" },
        "/mac/App": { type: "file", bytes: enc("d"), forks: { rsrc: new Blob([enc("RSRC")]) } },
      }),
      "/mac",
    );
    const { res } = await round(backing, OP.READ, { path: ".rsrc/App", offset: 0, argLen: 64 });
    expect(res.status).toBe(0);
    expect(dec(res.bytes)).toBe("RSRC");
  });
});

describe("createMacVolumeServicer — wiring", () => {
  test("exposes a SharedArrayBuffer and services one request via serviceOnce", async () => {
    const vfs = makeVfs({
      "/mac": { type: "folder" },
      "/mac/App": {
        type: "file",
        bytes: enc("d"),
        macType: "APPL",
        macCreator: "TEST",
        finderFlags: 0,
      },
    });
    const svc = createMacVolumeServicer(vfs, { autoDrain: false });
    expect(svc.sab).toBeInstanceOf(SharedArrayBuffer);
    const v = viewsOf(svc.sab);
    encodeRequest(v, OP.STAT, { path: "/mac/.finf/App" });
    await svc.serviceOnce();
    expect(JSON.parse(dec(decodeResponse(v).bytes))).toEqual({ type: "file", size: 16 });
    svc.stop();
  });

  test("maps a ring carved from a larger shared buffer (the wasm heap case)", async () => {
    // Executor's ring lives inside the guest wasm memory at _pc_vfs_ring(), not
    // a standalone SAB — drive that path: a big buffer, an aligned nonzero
    // offset, a bounded ring length.
    const big = new SharedArrayBuffer(1 << 20);
    const byteOffset = 4096; // 4-aligned
    const byteLength = DATA_OFFSET + 64 * 1024;
    const vfs = makeVfs({
      "/mac": { type: "folder" },
      "/mac/App": {
        type: "file",
        bytes: enc("d"),
        macType: "APPL",
        macCreator: "TEST",
        finderFlags: 0,
      },
    });
    const svc = createMacVolumeServicer(vfs, {
      autoDrain: false,
      ring: { buffer: big, byteOffset, byteLength },
    });
    expect(svc.sab).toBe(big);
    const v = viewsOf(big, byteOffset, byteLength);
    encodeRequest(v, OP.STAT, { path: "/mac/.rsrc/App" }); // no rsrc fork → null
    await svc.serviceOnce();
    expect(JSON.parse(dec(decodeResponse(v).bytes))).toBeNull();
    encodeRequest(v, OP.STAT, { path: "/mac/.finf/App" });
    await svc.serviceOnce();
    expect(JSON.parse(dec(decodeResponse(v).bytes))).toEqual({ type: "file", size: 16 });
    svc.stop();
  });

  test("subscribes for invalidation and stop() unsubscribes", async () => {
    let subCount = 0;
    let prefix = null;
    const vfs = makeVfs({ "/mac": { type: "folder" } });
    const realSub = vfs.subscribe.bind(vfs);
    vfs.subscribe = (p, cb) => {
      subCount++;
      prefix = p;
      return realSub(p, cb);
    };
    const svc = createMacVolumeServicer(vfs, { autoDrain: false });
    expect(subCount).toBe(1);
    expect(prefix).toBe("/mac/");
    svc.stop();
  });

  test("routes multiple mounts; read-only mount rejects writes (#660 run-from-anywhere)", async () => {
    const vfs = makeVfs({
      "/Home/Library/Mac": { type: "folder" },
      "/Home/Documents": { type: "folder" },
      "/Home/Documents/Game.app": { type: "file", bytes: enc("APP-BYTES") },
    });
    const svc = createMacVolumeServicer(vfs, {
      autoDrain: false,
      mounts: [{ prefix: "/mac", rootDir: "/Home/Library/Mac" }],
    });
    svc.addMount({ prefix: "/ext-0", rootDir: "/Home/Documents", readOnly: true });
    const v = viewsOf(svc.sab);
    const call = async (op, args) => {
      encodeRequest(v, op, args);
      await svc.serviceOnce();
      return decodeResponse(v);
    };
    // The external app reads live through its read-only mount.
    expect(JSON.parse(dec((await call(OP.STAT, { path: "/ext-0/Game.app" })).bytes))).toEqual({
      type: "file",
      size: 9,
    });
    expect(
      dec((await call(OP.READ, { path: "/ext-0/Game.app", offset: 0, argLen: 64 })).bytes),
    ).toBe("APP-BYTES");
    // A write to the read-only mount is EROFS; the /mac mount stays writable.
    expect(
      (await call(OP.WRITE, { path: "/ext-0/new.txt", offset: 0, argLen: 1, data: enc("x") }))
        .status,
    ).toBe(30); // EROFS
    expect(
      (await call(OP.WRITE, { path: "/mac/ok.txt", offset: 0, argLen: 2, data: enc("hi") })).wrote,
    ).toBe(2);
    // removeMount drops it: the path no longer resolves.
    svc.removeMount("/ext-0");
    expect(JSON.parse(dec((await call(OP.STAT, { path: "/ext-0/Game.app" })).bytes))).toBeNull();
    svc.stop();
  });

  test("an external write evicts the plain-file read cache (live re-read)", async () => {
    const vfs = makeVfs({
      "/mac": { type: "folder" },
      "/mac/f.txt": { type: "file", bytes: enc("one") },
    });
    const svc = createMacVolumeServicer(vfs, { autoDrain: false });
    const v = viewsOf(svc.sab);
    const read = async () => {
      encodeRequest(v, OP.READ, { path: "/mac/f.txt", offset: 0, argLen: 64 });
      await svc.serviceOnce();
      return dec(decodeResponse(v).bytes);
    };
    expect(await read()).toBe("one"); // fills cache
    // A Filer-side write (straight to the VFS, not through the backing) fires
    // the subscription → invalidatePath → the next guest read is live.
    await vfs.write("/mac/f.txt", { blob: new Blob([enc("two")]) });
    expect(await read()).toBe("two"); // re-read is live, not the cached "one"
    svc.stop();
  });
});
