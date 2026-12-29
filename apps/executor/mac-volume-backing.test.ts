import { required as requireFixture } from "../../sdk/std/testing/required.ts";
import { fixturePromise } from "../../sdk/std/testing/promise.ts";
// Tests for the sidecar-aware /mac backing (#660 Strategy B). Two layers:
//   • the backing driven directly (plain passthrough + .finf/.rsrc synthesis,
//     read-your-write, and the debounced fold into record xattrs/forks), and
//   • the backing behind the REAL futex transport (createServicer + a driven
//     SAB), proving it plugs into the same servicer the guest pthread will use.
import { test, expect, describe } from "bun:test";
import { macVolumeBacking, type MacRecord } from "./mac-volume-backing.ts";
import { createMacVolumeServicer } from "./mac-volume-servicer.ts";
import {
  createSab,
  viewsOf,
  encodeRequest,
  decodeResponse,
  createServicer,
  OP,
  DATA_OFFSET,
} from "../../sdk/system/kernel/futex.ts";
import { encodeFInfo, decodeFInfo } from "../../sdk/system/files/mac.ts";

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Parameters<TextDecoder["decode"]>[0]) => new TextDecoder().decode(b);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// A tiny absolute-path in-memory VFS with the Mac-xattr + fork fields the
// backing reads, and the stat/list/readBlob/write/patch/mkdir/remove/move/
// subscribe surface it drives.
interface StoredMacRecord extends MacRecord {
  type: "file" | "folder";
  bytes?: Uint8Array<ArrayBuffer>;
}
function validForks(value: unknown): value is Record<string, Blob | undefined> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((fork: unknown) => fork === undefined || fork instanceof Blob)
  );
}
function makeVfs(seed: Record<string, StoredMacRecord> = {}) {
  const store = new Map<string, StoredMacRecord>(); // absolute path -> record
  const subs: ((event: { path: string }) => void)[] = [];
  const parent = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
  const name = (p: string) => p.slice(p.lastIndexOf("/") + 1);
  for (const [path, rec] of Object.entries(seed)) store.set(path, rec);
  const notify = (path: string) => {
    for (const cb of subs) cb({ path });
  };
  return {
    _store: store,
    stat(path: string) {
      return fixturePromise(() => {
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
      });
    },
    list(path: string) {
      return fixturePromise(() => {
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
      });
    },
    readBlob(path: string) {
      return fixturePromise(() => {
        const r = store.get(path);
        if (!r || r.type !== "file") throw new Error("ENOENT: " + path);
        return new Blob([r.bytes ?? new Uint8Array(0)]);
      });
    },
    async write(path: string, record: object) {
      const blob: unknown = Reflect.get(record, "blob");
      if (!(blob instanceof Blob)) throw new TypeError("Mac VFS fixture writes require a Blob");
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const prev = store.get(path) ?? {};
      store.set(path, { ...prev, type: "file", bytes });
      notify(path);
    },
    patch(path: string, fields: object) {
      return fixturePromise(() => {
        const prev = store.get(path);
        if (!prev) return;
        const next = { ...prev };
        if ("forks" in fields) {
          const value = fields.forks;
          if (value != null && !validForks(value))
            throw new TypeError("Mac VFS fixture forks must contain Blobs");
          next.forks = value ?? undefined;
        }
        if ("macType" in fields) {
          const value = fields.macType;
          if (value !== undefined && typeof value !== "string")
            throw new TypeError("Invalid fixture macType");
          next.macType = value;
        }
        if ("macCreator" in fields) {
          const value = fields.macCreator;
          if (value !== undefined && typeof value !== "string")
            throw new TypeError("Invalid fixture macCreator");
          next.macCreator = value;
        }
        if ("finderFlags" in fields) {
          const value = fields.finderFlags;
          if (value !== undefined && typeof value !== "number")
            throw new TypeError("Invalid fixture finderFlags");
          next.finderFlags = value;
        }
        store.set(path, next);
        notify(path);
      });
    },
    mkdir(path: string) {
      return fixturePromise(() => {
        store.set(path, { type: "folder" });
        notify(path);
      });
    },
    remove(path: string) {
      return fixturePromise(() => {
        store.delete(path);
        notify(path);
      });
    },
    move(src: string, dst: string) {
      return fixturePromise(() => {
        const r = store.get(src);
        if (r) {
          store.delete(src);
          store.set(dst, r);
        }
        notify(dst);
      });
    },
    subscribe(_prefix: string, cb: (event: { path?: string }) => void) {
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
  const seed = (): Record<string, StoredMacRecord> => ({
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
    const rec = requireFixture(vfs._store.get("/mac/File"), "Folded Mac file record is present");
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
    const rsrc = requireFixture(vfs._store.get("/mac/File"), "Folded Mac file record is present")
      .forks?.rsrc;
    expect(rsrc).toBeInstanceOf(Blob);
    expect(
      dec(
        new Uint8Array(await requireFixture(rsrc, "Folded resource fork is present").arrayBuffer()),
      ),
    ).toBe("NEW-FORK");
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
    const rsrc = requireFixture(vfs._store.get("/mac/File"), "Folded Mac file record is present")
      .forks?.rsrc;
    expect(
      dec(
        new Uint8Array(await requireFixture(rsrc, "Folded resource fork is present").arrayBuffer()),
      ),
    ).toBe("AAAABBBBCCCC");
  });

  test("removing .rsrc clears the fork on the owning record", async () => {
    const vfs = makeVfs({
      "/mac": { type: "folder" },
      "/mac/File": { type: "file", bytes: enc("d"), forks: { rsrc: new Blob([enc("OLD")]) } },
    });
    const b = macVolumeBacking(vfs, "/mac");
    await b.remove(".rsrc/File");
    await sleep(350);
    expect(
      requireFixture(vfs._store.get("/mac/File"), "Folded Mac file record is present").forks,
    ).toBeFalsy();
  });

  test("truncate of a sidecar shrinks the folded fork", async () => {
    const vfs = makeVfs({
      "/mac": { type: "folder" },
      "/mac/File": { type: "file", bytes: enc("d"), forks: { rsrc: new Blob([enc("ABCDEFGH")]) } },
    });
    const b = macVolumeBacking(vfs, "/mac");
    await b.truncate(".rsrc/File", 3);
    await sleep(350);
    const rsrc = requireFixture(vfs._store.get("/mac/File"), "Folded Mac file record is present")
      .forks?.rsrc;
    expect(
      dec(
        new Uint8Array(await requireFixture(rsrc, "Folded resource fork is present").arrayBuffer()),
      ),
    ).toBe("ABC");
  });
});

describe("macVolumeBacking — through the real futex servicer", () => {
  // Drive the backing behind createServicer over a driven SAB (no waitAsync on
  // this side — encode request, service, decode response), the exact shape the
  // guest pthread's pc_vfs client will use.
  async function round(
    backing: Parameters<typeof createServicer>[1],
    op: Parameters<typeof encodeRequest>[1],
    args?: Parameters<typeof encodeRequest>[2],
  ) {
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
  const macDisk = (files: ReturnType<typeof makeVfs>) => [
    { prefix: "/mac", rootDir: "/mac", files },
  ];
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
    const svc = createMacVolumeServicer(vfs, { autoDrain: false, mounts: macDisk(vfs) });
    expect(svc.sab).toBeInstanceOf(SharedArrayBuffer);
    const v = viewsOf(svc.sab);
    encodeRequest(v, OP.STAT, { path: "/mac/.finf/App" });
    await svc.serviceOnce();
    expect(JSON.parse(dec(decodeResponse(v).bytes))).toEqual({ type: "file", size: 16 });
    await svc.stop();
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
      mounts: macDisk(vfs),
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
    await svc.stop();
  });

  test("subscribes for invalidation and stop() unsubscribes", () => {
    return fixturePromise(async () => {
      let subCount = 0;
      const subscription: { prefix: string | null } = { prefix: null };
      const vfs = makeVfs({ "/mac": { type: "folder" } });
      const realSub = vfs.subscribe.bind(vfs);
      vfs.subscribe = (p, cb) => {
        subCount++;
        subscription.prefix = p;
        return realSub(p, cb);
      };
      const svc = createMacVolumeServicer(vfs, { autoDrain: false, mounts: macDisk(vfs) });
      expect(subCount).toBe(1);
      expect(subscription.prefix).toBe("/mac/");
      await svc.stop();
    });
  });

  test("routes multiple mounts; read-only mount rejects writes (#660 run-from-anywhere)", async () => {
    const vfs = makeVfs({
      "/Home/Library/Mac": { type: "folder" },
      "/Home/Documents": { type: "folder" },
      "/Home/Documents/Game.app": { type: "file", bytes: enc("APP-BYTES") },
    });
    const svc = createMacVolumeServicer(vfs, {
      autoDrain: false,
      mounts: [{ prefix: "/mac", rootDir: "/Home/Library/Mac", files: vfs }],
    });
    svc.addMount({ prefix: "/ext-0", rootDir: "/Home/Documents", files: vfs, readOnly: true });
    const v = viewsOf(svc.sab);
    const call = async (
      op: Parameters<typeof encodeRequest>[1],
      args?: Parameters<typeof encodeRequest>[2],
    ) => {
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
    await svc.stop();
  });

  test("an external write evicts the plain-file read cache (live re-read)", async () => {
    const vfs = makeVfs({
      "/mac": { type: "folder" },
      "/mac/f.txt": { type: "file", bytes: enc("one") },
    });
    const svc = createMacVolumeServicer(vfs, { autoDrain: false, mounts: macDisk(vfs) });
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
    await svc.stop();
  });
});
