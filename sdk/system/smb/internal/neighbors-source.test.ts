// Tests for SmbNeighbors (Filer ▸ Neighbors SMB NeighborSource):
// passive Browser discovery, active NBSTAT discovery, File Sharing Off guidance
// card, connect -> volumes -> mount -> list/stat/readBlob/openReadSource/write/
// move/remove -> unmount -> disconnect.

import { describe, expect, test } from "bun:test";
import type { FileEntry, WriteRecord } from "../../files.ts";
import { buildNbstatResponse, encodeNetBiosName, NB_SUFFIX, SV_TYPE } from "./netbios.ts";
import { ShareHost, shareSpecs, SmbStatusError, type ShareVfs } from "./shares.ts";
import { NTSTATUS } from "./types.ts";
import { STYPE, type SmbServerBackend } from "./smb2.ts";
import { SmbConnectionMux } from "./server-dispatch.ts";
import { readWhole, type SmbByteStream } from "./smb-client.ts";
import { SmbNeighbors } from "./neighbors-source.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { portFs, serveFsOverPort } from "../../../platform/vendors/unkernel/yore-fs.ts";
import { createNativeSqliteUserFs } from "../../files/internal/backends/native-sqlite-user-fs.ts";
import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";
import { ninePVfs, type NinePFiles } from "../../files/internal/ninep-vfs.ts";
import { createVfsInstance } from "../../files/internal/vfs-instance.ts";
import {
  createNeighborsFs,
  createNeighborSourceRegistry,
} from "../../neighbors/internal/sources.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

function makeGuestServer(): {
  dial: (port: number) => SmbByteStream;
  files: Map<string, FileEntry & { _bytes?: Uint8Array }>;
  /** Somebody there saves a file. */
  save: (path: string, body: string) => void;
  /** It keeps nothing more, and says so when it is written to, as Windows does,
   *  or when the file is closed. */
  full: boolean;
  fullAtClose: boolean;
  /** It takes no Unicode, as Windows 95 does. */
  oem: boolean;
  /** How many renames it does before it refuses them. */
  renames: number;
} {
  const guest = { full: false, fullAtClose: false, oem: false, renames: Infinity };
  let nextId = 1;
  const byId = new Map<string, FileEntry & { _bytes?: Uint8Array }>();
  const byPath = new Map<string, FileEntry & { _bytes?: Uint8Array }>();
  const seed = (path: string, type: "folder" | "file", body?: string) => {
    const id = `id-${String(nextId++)}`;
    const bytes = body !== undefined ? enc.encode(body) : undefined;
    const rec: FileEntry & { _bytes?: Uint8Array } = {
      id,
      name: path.slice(path.lastIndexOf("/") + 1) || "/",
      path,
      parent: path.slice(0, path.lastIndexOf("/")) || "/",
      type,
      size: bytes?.length ?? 0,
      modifiedAt: 1_700_000_000_000,
      createdAt: 1_700_000_000_000,
      _bytes: bytes,
    };
    byId.set(id, rec);
    byPath.set(path, rec);
  };
  seed("/Home/Public", "folder");
  seed("/Home/Public/Welcome.txt", "file", "from windows guest");

  const vfs: ShareVfs = {
    list: (p) =>
      Promise.resolve([...byPath.values()].filter((r) => r.parent === p && r.path !== p)),
    stat: (p) => Promise.resolve(byPath.get(p) ?? null),
    readBlob: (p) => {
      const r = byPath.get(p);
      if (!r) return Promise.reject(new Error("ENOENT"));
      return Promise.resolve(new Blob([r._bytes ? r._bytes.slice() : new Uint8Array(0)]));
    },
    async write(p, record: WriteRecord) {
      if (guest.fullAtClose && record.blob instanceof Blob && record.blob.size > 0)
        throw new Error("ENOSPC");
      const bytes = new Uint8Array(
        await (record.blob instanceof Blob ? record.blob : new Blob([])).arrayBuffer(),
      );
      const id = `id-${String(nextId++)}`;
      const rec: FileEntry & { _bytes?: Uint8Array } = {
        id,
        name: p.slice(p.lastIndexOf("/") + 1),
        path: p,
        parent: p.slice(0, p.lastIndexOf("/")) || "/",
        type: "file",
        size: bytes.length,
        modifiedAt: 1_700_000_000_000,
        createdAt: 1_700_000_000_000,
        _bytes: bytes,
      };
      byId.set(id, rec);
      byPath.set(p, rec);
      return rec;
    },
    renameById: (id, to) => {
      const r = byId.get(id);
      if (!r) return Promise.reject(new Error("ENOENT"));
      if (r.path) byPath.delete(r.path);
      const next = `${r.parent ?? ""}/${to.name}`;
      const upd = { ...r, name: to.name, path: next };
      byId.set(id, upd);
      byPath.set(next, upd);
      return Promise.resolve(upd);
    },
    removeById: (id) => {
      const r = byId.get(id);
      if (r) {
        byId.delete(id);
        if (r.path) byPath.delete(r.path);
      }
      return Promise.resolve();
    },
    isWritablePath: () => true,
    beginSession: () => Promise.resolve({ id: "s1", end: () => Promise.resolve() }),
    pathFor: (id) => Promise.resolve(byId.get(id)?.path ?? null),
    statById: (id) => Promise.resolve(byId.get(id) ?? null),
    async writeById(id, record: WriteRecord) {
      const r = byId.get(id);
      if (!r) throw new Error("ENOENT");
      const bytes = new Uint8Array(
        await (record.blob instanceof Blob ? record.blob : new Blob([])).arrayBuffer(),
      );
      if (guest.fullAtClose && bytes.length > 0) throw new Error("ENOSPC");
      r._bytes = bytes;
      r.size = bytes.length;
      return r;
    },
  };

  const host = new ShareHost({
    vfs,
    shares: shareSpecs(["/Public"], () => true, "/Home"),
    isShared: () => true,
  });

  const backend: SmbServerBackend = {
    serverName: "WINXP",
    workgroup: "WORKGROUP",
    serverGuid: new Uint8Array(16).fill(0x33),
    comment: "Windows XP VM",
    listShares: () =>
      Promise.resolve([
        ...host.shares.map((s) => ({ name: s.name, type: STYPE.DISKTREE, remark: s.remark })),
        { name: "IPC$", type: STYPE.IPC_SPECIAL, remark: "IPC Service" },
      ]),
    findShare: (_s, name) => Promise.resolve(host.findShare(name)),
    open: (p) => host.open(p),
    read: (h, o, l) => host.read(h, o, l),
    write: (h, o, d) =>
      guest.full
        ? Promise.reject(new SmbStatusError(NTSTATUS.DISK_FULL, "full"))
        : host.write(h, o, d),
    setEndOfFile: (h, s) => host.setEndOfFile(h, s),
    setMtime: (h, m) => host.setBasicInfo(h, m),
    setDeleteOnClose: (h, f) => host.setDeleteOnClose(h, f),
    rename: (h, t, r) =>
      guest.renames-- > 0
        ? host.rename(h, t, r)
        : Promise.reject(new SmbStatusError(NTSTATUS.ACCESS_DENIED, "refused")),
    statHandle: (h) => host.statHandle(h),
    queryDirectory: (h, pat, o) => host.queryDirectory(h, pat, o),
    fsSpace: (_s, name) => host.fsSpace(name),
    flush: (h) => host.flush(h),
    closeHandle: (h, a) => host.closeHandle(h, a),
    closeSession: (k) => host.closeSessionHandles(k),
  };

  return Object.assign(guest, {
    files: byPath,
    save: (path: string, body: string) => {
      seed(path, "file", body);
    },
    dial: (port) => {
      let stream: SmbByteStream | null = null;
      const mux = new SmbConnectionMux({
        directTcp: port === 445,
        backend,
        connId: "guest-1",
        send: (answer) => {
          const b = answer.slice();
          // The capabilities of a NEGOTIATE answer, after NetBIOS's four bytes.
          const at = 4 + 33 + 19;
          if (guest.oem && b[4] === 0xff && b[8] === 0x72) b[at] = (b[at] ?? 0) & ~0x04;
          queueMicrotask(() => {
            stream?.onData?.(b);
          });
        },
      });
      stream = {
        onData: null,
        onClose: null,
        send: (b) => {
          queueMicrotask(() => {
            mux.pushBytes(b);
          });
        },
        close: () => {
          void mux.close(true);
        },
      };
      return stream;
    },
  });
}

describe("SmbNeighbors (Filer ▸ Neighbors source)", () => {
  test("discovers file-sharing guest + File-Sharing-Off guest, mounts share, and reads/writes files", async () => {
    const guest = makeGuestServer();
    const nbWildcard = encodeNetBiosName("*", 0x00);

    const source = new SmbNeighbors({
      guestIpv4s: () => ["10.0.2.100", "10.0.2.101"],
      selfIp: () => "10.0.2.1",
      ownNames: () => new Set(["YORE"]),
      connectTcp: (host, port) => {
        if (host === "10.0.2.100" && port === 445) return Promise.resolve(guest.dial(445));
        return Promise.reject(new Error("ECONNREFUSED"));
      },
      udpRoundTrip: (host, _port, data) => {
        const trnId = new DataView(data.buffer, data.byteOffset).getUint16(0, false);
        if (host === "10.0.2.100") {
          return Promise.resolve(
            buildNbstatResponse({
              trnId,
              encodedName: nbWildcard,
              entries: [
                { name: "WINXP", suffix: NB_SUFFIX.WORKSTATION, group: false, active: true },
                { name: "WINXP", suffix: NB_SUFFIX.FILE_SERVER, group: false, active: true },
              ],
            }),
          );
        }
        if (host === "10.0.2.101") {
          // Only <00> Workstation, NO <20> File Server -> File Sharing Off card!
          return Promise.resolve(
            buildNbstatResponse({
              trnId,
              encodedName: nbWildcard,
              entries: [
                { name: "WIN98", suffix: NB_SUFFIX.WORKSTATION, group: false, active: true },
              ],
            }),
          );
        }
        return Promise.resolve(null);
      },
    });

    // Own announcements are ignored
    source.recordAnnouncement({
      ip: "10.0.2.1",
      serverName: "YORE",
      workgroup: "WORKGROUP",
      comment: "Self",
      serverType: SV_TYPE.SERVER,
    });
    expect(source.hosts()).toHaveLength(0);

    // Active sweep discovers both WINXP (available) and WIN98 (File Sharing Off)
    source.browse();
    await new Promise((r) => setTimeout(r, 40));

    const hosts = source.hosts();
    expect(hosts).toHaveLength(2);
    const xp = hosts.find((h) => h.name === "WINXP");
    const w98 = hosts.find((h) => h.name === "WIN98");
    expect(xp?.state).toBe("available");
    expect(w98?.state).toBe("error");
    expect(w98?.headline).toContain("File Sharing is off");
    expect(w98?.steps?.length).toBeGreaterThan(0);

    // Connect, list volumes, mount Public
    const conn = await source.connect("10.0.2.100", { method: "guest" });
    expect(conn).toEqual({ ok: true });
    const vols = await source.volumes("10.0.2.100");
    expect(vols.map((v) => v.name)).toEqual(["Public"]);

    const mounted = await source.mountVolume("10.0.2.100", "Public");
    expect(mounted).toEqual({ ok: true });

    // List, readBlob, openReadSource, write, move, remove
    const listed = await source.fs.list("10.0.2.100", "/Public");
    expect(listed.map((r) => r.name)).toEqual(["Welcome.txt"]);

    const blob = await source.fs.readBlob?.("10.0.2.100", "/Public/Welcome.txt");
    expect(await blob?.text()).toBe("from windows guest");

    const rs = await source.fs.openReadSource?.("10.0.2.100", "/Public/Welcome.txt");
    expect(rs?.size).toBe(18);
    expect(dec.decode((await rs?.read(5, 7)) ?? new Uint8Array(0))).toBe("windows");
    await rs?.close();

    await source.fs.write?.("10.0.2.100", "/Public/New.txt", {
      blob: new Blob([enc.encode("written from filer")]),
    });
    expect(dec.decode(guest.files.get("/Home/Public/New.txt")?._bytes)).toBe("written from filer");

    const moved = await source.fs
      .move?.("10.0.2.100", "/Public/New.txt", "/Public/Welcome.txt", { overwrite: false })
      .catch((error: unknown) => error);
    expect(moved).toMatchObject({ code: "EEXIST" });
    await source.fs.move?.("10.0.2.100", "/Public/New.txt", "/Public/Moved.txt", {
      overwrite: false,
    });
    expect(guest.files.has("/Home/Public/Moved.txt")).toBe(true);

    await source.fs.remove?.("10.0.2.100", "/Public/Moved.txt");
    expect(guest.files.has("/Home/Public/Moved.txt")).toBe(false);

    // ID round-trip
    const id = source.idFor("10.0.2.100", "/Public/Welcome.txt");
    expect(id.startsWith("smb:")).toBe(true);
    expect(source.parseId(id)).toEqual({ host: "10.0.2.100", remote: "/Public/Welcome.txt" });

    await source.closeAll();
  });
});

describe("Yore's files and a share, through the VFS", () => {
  /** A share mounted at /Neighbors/WINXP/Public beside a Home on a disk. On port
   *  445 it speaks SMB2, on 139 SMB1. */
  async function world(its = 445, oem = false) {
    const guest = makeGuestServer();
    guest.oem = oem;
    const source = new SmbNeighbors({
      guestIpv4s: () => ["10.0.2.100"],
      selfIp: () => "10.0.2.1",
      ownNames: () => new Set(["YORE"]),
      connectTcp: (_host, port) =>
        port === its ? Promise.resolve(guest.dial(its)) : Promise.reject(new Error("ECONNREFUSED")),
      udpRoundTrip: () => Promise.resolve(null),
    });
    source.recordAnnouncement({
      ip: "10.0.2.100",
      serverName: "WINXP",
      workgroup: "WORKGROUP",
      comment: "",
      serverType: SV_TYPE.SERVER,
    });
    const registry = createNeighborSourceRegistry();
    registry.register(source);
    const neighbors = createNeighborsFs({ registry, invalidate: () => {} });
    const folder = await mkdtemp(join(tmpdir(), "yore-smb-"));
    const vfs = createVfsInstance({ userFs: createNativeSqliteUserFs({ rootDirectory: folder }) });
    await vfs.init();
    vfs.mount("/Neighbors", neighbors, {});
    expect(await source.connect("10.0.2.100", { method: "guest" })).toEqual({ ok: true });
    expect(await source.mountVolume("10.0.2.100", "Public")).toEqual({ ok: true });
    await vfs.list("/Neighbors/WINXP");
    const share = "/Neighbors/WINXP/Public";
    return {
      source,
      guest,
      vfs,
      share,
      there(this: void, name: string): string | undefined {
        const file = guest.files.get(`/Home/Public/${name}`);
        return file && dec.decode(file._bytes);
      },
      async end(this: void) {
        await source.closeAll();
        await vfs.dispose();
        await rm(folder, { recursive: true, force: true });
      },
    };
  }

  test("a file made, added to or copied there holds what it was given", async () => {
    const { vfs, share, there, end } = await world();
    try {
      const made = await vfs.openWrite(`${share}/made.txt`);
      await made.write(enc.encode("one "));
      await made.write(enc.encode("two"));
      await made.close();
      expect(there("made.txt")).toBe("one two");
      const more = await vfs.openWrite(`${share}/made.txt`, { append: true });
      await more.write(enc.encode(" and more"));
      await more.close();
      expect(there("made.txt")).toBe("one two and more");
      // Each way a file is kept here.
      await vfs.write("/Home/text", { type: "note", body: "as text" });
      await vfs.write("/Home/bytes", { type: "file", blob: new Blob(["as bytes"]) });
      const grown = await vfs.openWrite("/Home/grown");
      await grown.write(enc.encode("in "));
      await grown.write(enc.encode("parts"));
      await grown.close();
      const png = String.fromCharCode(137, 80, 78, 71);
      await vfs.write("/Home/p.png", { type: "image", body: `data:image/png;base64,${btoa(png)}` });
      for (const name of ["text", "bytes", "grown", "p.png"])
        await vfs.copy(`/Home/${name}`, `${share}/${name}`);
      expect(there("text")).toBe("as text");
      expect(there("bytes")).toBe("as bytes");
      expect(there("grown")).toBe("in parts");
      expect((await vfs.readBlob(`${share}/p.png`)).size).toBe(4);
      await vfs.copy(`${share}/grown`, "/Home/back");
      expect(await (await vfs.readBlob("/Home/back")).text()).toBe("in parts");
    } finally {
      await end();
    }
  });

  test("what has no bytes to give is refused, and nothing is made there", async () => {
    const { vfs, share, there, end } = await world();
    try {
      await vfs.write("/Home/link", { type: "alias", target: "/Home/x" });
      const code = (promise: Promise<unknown>) =>
        promise.then(
          () => "done",
          (error: unknown) => (error as { code?: string; name?: string }).code ?? "TypeError",
        );
      expect(await code(vfs.copy("/Home/link", `${share}/link`))).toBe("ENOTSUP");
      expect(await code(vfs.write(`${share}/odd`, { type: "file", blob: {} } as never))).toBe(
        "TypeError",
      );
      expect(await code(vfs.write("/Home/odd", { type: "file", blobs: ["x"] } as never))).toBe(
        "TypeError",
      );
      expect(await vfs.stat("/Home/odd")).toBeNull();
      expect(there("link")).toBeUndefined();
      expect(there("odd")).toBeUndefined();
    } finally {
      await end();
    }
  });

  /** A Linux guest with this file system, and `mv` as it does it between two
   *  disks. Linux tells it of no error in close(). */
  function linux(vfs: NinePFiles) {
    const notices: string[] = [];
    const { port1, port2 } = new MessageChannel();
    const stop = serveFsOverPort(
      ninePVfs(vfs, (text) => notices.push(text)),
      port1,
    );
    const fs = portFs(port2);
    const only = { read: false, write: false, append: false, truncate: false };
    return {
      stop,
      notices,
      fs,
      only,
      async move(this: void, from: string, to: string, over = false) {
        const read = await fs.open(from, { ...only, read: true });
        const bytes = await read.read(0, 1000);
        await read.close();
        const write = over
          ? await fs.open(to, { ...only, write: true, truncate: true })
          : await fs.create(to);
        try {
          await write.write(0, bytes);
        } finally {
          await Promise.resolve(write.close()).catch(() => {});
        }
        await fs.remove(from, false);
      },
    };
  }

  const DIALECTS = [
    ["SMB2", 445],
    ["SMB1", 139],
  ] as const;

  test.each(DIALECTS)(
    "%s: moved by a Linux guest, a file is there before it is gone here",
    async (_name, port) => {
      const { guest, vfs, share, there, end } = await world(port);
      const { stop, move, notices, fs, only } = linux(vfs);
      const code = (work: Promise<unknown>) =>
        work.then(
          () => "",
          (error: unknown) => (error as { code?: string }).code,
        );
      const here = async (name: string) => (await vfs.readBlob(`/Home/${name}`)).text();
      try {
        for (const name of ["a", "b", "c"])
          await vfs.write(`/Home/${name}`, { type: "file", blob: new Blob([`precious ${name}`]) });
        await move("/Home/a", `${share}/a`);
        expect(there("a")).toBe("precious a");
        expect(await vfs.stat("/Home/a")).toBeNull();
        // The share takes no more: the write says so, and the file stays here.
        guest.full = true;
        expect(await code(move("/Home/b", `${share}/b`))).toBe("ENOSPC");
        expect(await here("b")).toBe("precious b");
        // It was given up: whoever opens it next, while it is still open, gets what
        // the server has.
        const lost = await fs.open(`${share}/a`, { ...only, write: true, truncate: true });
        expect(await code(Promise.resolve(lost.write(0, enc.encode("new"))))).toBe("ENOSPC");
        const next = await fs.open(`${share}/a`, { ...only, read: true });
        expect(dec.decode(await next.read(0, 100))).toBe("precious a");
        await next.close();
        await lost.close();
        // What it was to replace stays as it was, with nothing beside it.
        expect(await code(move("/Home/b", `${share}/a`, true))).toBe("ENOSPC");
        expect(there("a")).toBe("precious a");
        expect([...guest.files.keys()].filter((path) => path.includes("~yore"))).toEqual([]);
        guest.full = false;
        expect(notices).toEqual([]);
        // A server that says so only at the close: the guest does not hear it, so
        // the original is not removed, and the desktop tells why.
        guest.fullAtClose = true;
        expect(await code(move("/Home/c", `${share}/c`))).toBe("EIO");
        expect(await here("c")).toBe("precious c");
        expect(notices).toEqual([`/Home/c is not removed: ${share}/c could not be written`]);
        expect(await code(move("/Home/b", `${share}/a`, true))).toBe("EIO");
        expect(there("a")).toBe("precious a");
        guest.fullAtClose = false;
        await move("/Home/b", `${share}/a`, true);
        expect(there("a")).toBe("precious b");
      } finally {
        await stop();
        await end();
      }
    },
  );

  test("a Linux guest reads what it wrote there, and adds to it", async () => {
    const { vfs, share, there, end } = await world();
    const { stop, fs, only } = linux(vfs);
    const text = (bytes: Uint8Array) => dec.decode(bytes);
    try {
      const file = await fs.create(`${share}/log`);
      await file.write(0, enc.encode("one "));
      await file.write(4, enc.encode("two "));
      expect(text(await file.read(0, 100))).toBe("one two ");
      await file.write(8, enc.encode("three"));
      await file.close();
      expect(there("log")).toBe("one two three");
      const more = await fs.open(`${share}/log`, { ...only, write: true, append: true });
      await more.write(0, enc.encode(" four"));
      await more.close();
      expect(there("log")).toBe("one two three four");
      // In the middle.
      const change = await fs.open(`${share}/log`, { ...only, read: true, write: true });
      await change.write(4, enc.encode("TWO"));
      await change.close();
      expect(there("log")).toBe("one TWO three four");
      // Emptied when it is opened to be written anew: when it is done with.
      const again = await fs.open(`${share}/log`, { ...only, write: true, truncate: true });
      expect(there("log")).toBe("one TWO three four");
      await again.close();
      expect(there("log")).toBe("");
    } finally {
      await stop();
      await end();
    }
  });

  test.each(DIALECTS)(
    "%s: a new file that is given up takes nobody else's of that name with it",
    async (_name, port) => {
      const { guest, vfs, share, there, end } = await world(port);
      try {
        for (const ends of ["abort", "close"] as const) {
          const mine = await vfs.openWrite(`${share}/two`, { mime: "text/plain" });
          await mine.write(new Blob(["half"]));
          guest.save("/Home/Public/two", "theirs, whole");
          if (ends === "abort") await mine.abort();
          else
            expect(await mine.close().catch((e: unknown) => e)).toMatchObject({ code: "EEXIST" });
          expect(there("two")).toBe("theirs, whole");
          expect([...guest.files.keys()].filter((path) => path.includes("~yore"))).toEqual([]);
          guest.files.delete("/Home/Public/two");
        }
      } finally {
        await end();
      }
    },
  );

  test.each(DIALECTS)("%s: a file that is cut and fails then is as it was", async (_name, port) => {
    const { guest, vfs, share, there, end } = await world(port);
    const { stop, fs, only } = linux(vfs);
    try {
      await vfs.write(`${share}/log`, { type: "file", blob: new Blob(["twenty letters here!"]) });
      for (const full of [true, false]) {
        const file = await vfs.openWrite(`${share}/log`, { append: true });
        await file.truncate(6);
        expect(there("log")).toBe("twenty letters here!");
        guest.full = full;
        await file.write(new Blob([" more"])).catch(() => {});
        guest.full = false;
        await file.close().catch(() => {});
        expect(there("log")).toBe(full ? "twenty letters here!" : "twenty more");
      }
      const guests = await fs.open(`${share}/log`, { ...only, read: true, write: true });
      await guests.setattr({ size: 3 });
      guest.full = true;
      await Promise.resolve(guests.write(3, enc.encode("x"))).catch(() => {});
      await Promise.resolve(guests.close()).catch(() => {});
      guest.full = false;
      expect(there("log")).toBe("twenty more");
      expect([...guest.files.keys()].filter((path) => path.includes("~yore"))).toEqual([]);
    } finally {
      await stop();
      await end();
    }
  });

  test.each(DIALECTS)(
    "%s: a folder that lets nobody rename takes new files, and an error comes at the write",
    async (_name, port) => {
      const { guest, vfs, share, there, end } = await world(port);
      const { stop, fs } = linux(vfs);
      const files = () => [...guest.files.keys()].map((path) => path.replace("/Home/Public", ""));
      try {
        guest.renames = 0;
        const before = files();
        const made = await vfs.write(`${share}/in.txt`, { type: "file", blob: new Blob(["mine"]) });
        expect(made).toMatchObject({ name: "in.txt", size: 4 });
        expect(there("in.txt")).toBe("mine");
        const heard = (work: unknown) =>
          Promise.resolve(work).then(
            () => "",
            (error: unknown) => (error as { code?: string }).code,
          );
        // A growing file: the part goes.
        const grows = await vfs.openWrite(`${share}/log`);
        await grows.write(new Blob(["some"]));
        expect(files()).toEqual([...before, "/in.txt", "/log"]);
        guest.full = true;
        expect(await heard(grows.write(new Blob([" more"])))).toBe("ENOSPC");
        guest.full = false;
        await grows.close().catch(() => {});
        expect(files()).toEqual([...before, "/in.txt"]);
        // As `mv` of a Linux guest does it, which makes it empty first, and removes
        // it itself when it hears that a write failed.
        const file = await fs.create(`${share}/log`);
        await file.write(0, enc.encode("some"));
        // In its place, and not beside it until the file is closed.
        expect(files()).toEqual([...before, "/in.txt", "/log"]);
        guest.full = true;
        expect(await heard(file.write(4, enc.encode(" more")))).toBe("ENOSPC");
        await heard(file.close());
        guest.full = false;
        // An SMB1 server cannot cut a file.
        expect(there("log")).toBe(port === 139 ? "some" : "");
        guest.files.delete("/Home/Public/log");
        const whole = await fs.create(`${share}/log`);
        await whole.write(0, enc.encode("all of it"));
        await whole.close();
        expect(there("log")).toBe("all of it");
        guest.files.delete("/Home/Public/log");
        // One that is there is not written over.
        const other = { type: "file", blob: new Blob(["other"]) };
        expect(await heard(vfs.write(`${share}/in.txt`, other))).toBe("EACCES");
        expect(there("in.txt")).toBe("mine");
        expect(files()).toEqual([...before, "/in.txt"]);
      } finally {
        await stop();
        await end();
      }
    },
  );

  test.each(DIALECTS)(
    "%s: a large file goes there and back, and takes another's place whole",
    async (_name, port) => {
      const { guest, vfs, share, end } = await world(port);
      try {
        const bytes = Uint8Array.from({ length: 2_500_000 }, (_, at) => (at * 7 + (at >> 9)) & 255);
        const at = `/Home/Public/big.bin`;
        const kept = () => guest.files.get(at)?._bytes;
        await vfs.write("/Home/big.bin", {
          type: "file",
          blob: new Blob([bytes]),
          size: bytes.length,
        });
        const made = await vfs.copy("/Home/big.bin", `${share}/big.bin`);
        expect(made).toMatchObject({
          path: `${share}/big.bin`,
          name: "big.bin",
          size: bytes.length,
        });
        expect(kept()).toEqual(bytes);
        const other = bytes.slice().reverse();
        await vfs.write("/Home/other.bin", {
          type: "file",
          blob: new Blob([other]),
          size: other.length,
        });
        guest.full = true;
        const refused = await vfs
          .copy("/Home/other.bin", `${share}/big.bin`)
          .catch((e: unknown) => e);
        expect(refused).toMatchObject({ code: "ENOSPC" });
        guest.full = false;
        expect(kept()).toEqual(bytes);
        await vfs.copy("/Home/other.bin", `${share}/big.bin`);
        expect(kept()).toEqual(other);
        expect([...guest.files.keys()].filter((path) => path.includes("~yore"))).toEqual([]);
        await vfs.copy(`${share}/big.bin`, "/Home/back.bin");
        expect(new Uint8Array(await (await vfs.readBlob("/Home/back.bin")).arrayBuffer())).toEqual(
          other,
        );
      } finally {
        await end();
      }
    },
  );

  test("a file with a letter outside ASCII on Windows 95 is replaced under its own name", async () => {
    const unbind = bindTestStorage(new Map());
    const { guest, source, vfs, share, there, end } = await world(139, true);
    const code = (path: string) =>
      vfs.write(path, { type: "file", blob: new Blob(["newest"]) }).then(
        () => "",
        (error: unknown) => (error as { code?: string }).code,
      );
    try {
      // Named there, as a new name with such a letter is not sent.
      await vfs.write(`${share}/a.txt`, { type: "file", blob: new Blob(["old"]) });
      const made = guest.files.get("/Home/Public/a.txt");
      if (!made) throw new Error("no file");
      guest.files.delete("/Home/Public/a.txt");
      Object.assign(made, { name: "\u00e5.txt", path: "/Home/Public/\u00e5.txt" });
      guest.files.set("/Home/Public/\u00e5.txt", made);
      expect((await vfs.list(share)).map((entry) => entry.name)).toContain("\u00e5.txt");
      await vfs.write(`${share}/\u00e5.txt`, { type: "file", blob: new Blob(["newer"]) });
      expect(there("\u00e5.txt")).toBe("newer");
      // This server lets nobody rename a file of its own: that one stays as it was.
      expect(await code(`${share}/Welcome.txt`)).toBe("EACCES");
      expect(there("Welcome.txt")).toBe("from windows guest");
      guest.full = true;
      expect(await code(`${share}/\u00e5.txt`)).toBe("ENOSPC");
      expect(there("\u00e5.txt")).toBe("newer");
      guest.full = false;

      // The connection is as good as gone while the two change places: the old
      // one is left under a name that says what it is, and the new one gets its
      // place at the next visit.
      const notices: string[] = [];
      source.onNotice((text) => notices.push(text));
      guest.renames = 1;
      expect(await code(`${share}/\u00e5.txt`)).toBe("EIO");
      expect(there("\u00e5.txt")).toBeUndefined();
      expect(there("\u00e5 (old copy).txt")).toBe("newer");
      guest.renames = Infinity;
      await source.unmountVolume("10.0.2.100", "Public");
      expect(await source.mountVolume("10.0.2.100", "Public")).toEqual({ ok: true });
      expect(there("\u00e5.txt")).toBe("newest");
      expect(there("\u00e5 (old copy).txt")).toBe("newer");
      expect(notices).toEqual([
        "“\u00e5.txt” is there now as it was last saved here, which had been cut short. " +
          "What it was before is “\u00e5 (old copy).txt”.",
      ]);
      expect([...guest.files.keys()].filter((path) => path.includes("~yore"))).toEqual([]);
    } finally {
      unbind();
      await end();
    }
  });
});

test("a name with a backslash is not sent: there it would be a file in a folder", async () => {
  for (const wanted of [445, 139]) {
    const guest = makeGuestServer();
    let sent = 0;
    const source = new SmbNeighbors({
      guestIpv4s: () => ["10.0.2.100"],
      selfIp: () => "10.0.2.1",
      ownNames: () => new Set(["YORE"]),
      connectTcp: (_host, port) => {
        if (port !== wanted) return Promise.reject(new Error("ECONNREFUSED"));
        const stream = guest.dial(wanted);
        const send = stream.send.bind(stream);
        stream.send = (bytes) => {
          sent++;
          send(bytes);
        };
        return Promise.resolve(stream);
      },
      udpRoundTrip: () => Promise.resolve(null),
    });
    const host = "10.0.2.100";
    source.recordAnnouncement({
      ip: host,
      serverName: "WINXP",
      workgroup: "WORKGROUP",
      comment: "",
      serverType: SV_TYPE.SERVER,
    });
    expect(await source.connect(host, { method: "guest" })).toEqual({ ok: true });
    expect(await source.mountVolume(host, "Public")).toEqual({ ok: true });
    const { fs } = source;
    const name = "/Public/dir\\q.txt";
    const before = sent;
    const acts: (() => unknown)[] = [
      () => fs.list(host, name),
      () => fs.stat(host, name),
      () => fs.readBlob?.(host, name),
      () => fs.openReadSource?.(host, name),
      () => fs.write?.(host, name, { body: "x" }),
      () => fs.mkdir?.(host, name),
      () => fs.move?.(host, name, "/Public/b", { overwrite: false }),
      () => fs.move?.(host, "/Public/Welcome.txt", name, { overwrite: false }),
      () => fs.remove?.(host, name),
    ];
    for (const act of acts) {
      const failure = await Promise.resolve()
        .then(act)
        .catch((error: unknown) => error);
      expect(failure).toMatchObject({ code: "EINVAL" });
    }
    expect(sent).toBe(before);
    await source.closeAll();
  }
});

test("a file is read whole, or not at all", async () => {
  const share = (size: number, gives: number[]) => ({
    stat: () => Promise.resolve({ size } as never),
    readRange: () => Promise.resolve(new Uint8Array(gives.shift() ?? 0)),
  });
  expect((await readWhole(share(7, [4, 3]), "a")).map((piece) => piece.length)).toEqual([4, 3]);
  const failure = await readWhole(share(7, [4]), "a").catch((error: unknown) => error);
  expect(failure).toMatchObject({ code: "EIO" });
  // The server's word on the size, before anything is read.
  let reads = 0;
  const claims = (size: number) => ({
    stat: () => Promise.resolve({ size } as never),
    readRange: () => {
      reads++;
      return Promise.resolve(new Uint8Array(1));
    },
  });
  const code = async (size: number) =>
    readWhole(claims(size), "a").then(
      () => "read",
      (error: unknown) => (error as { code?: string }).code,
    );
  expect(await code(2 ** 30 + 1)).toBe("EFBIG");
  expect(await code(2 ** 53)).toBe("EIO");
  expect(await code(-1)).toBe("EIO");
  expect(await code(NaN)).toBe("EIO");
  expect(reads).toBe(0);
  expect(await readWhole(share(7, [9]), "a").catch(() => "longer")).toBe("longer");
  const none = { ...share(0, []), stat: () => Promise.resolve(null) };
  expect(await readWhole(none, "a").catch((error: unknown) => error)).toMatchObject({
    code: "ENOENT",
  });
});
