// Tests for SmbNeighbors (Filer ▸ Neighbors SMB NeighborSource):
// passive Browser discovery, active NBSTAT discovery, File Sharing Off guidance
// card, connect -> volumes -> mount -> list/stat/readBlob/openReadSource/write/
// move/remove -> unmount -> disconnect.

import { describe, expect, test } from "bun:test";
import type { FileEntry, WriteRecord } from "../../files.ts";
import { buildNbstatResponse, encodeNetBiosName, NB_SUFFIX, SV_TYPE } from "./netbios.ts";
import { ShareHost, shareSpecs, type ShareVfs } from "./shares.ts";
import { STYPE, type SmbServerBackend } from "./smb2.ts";
import { SmbConnectionMux } from "./server-dispatch.ts";
import type { SmbByteStream } from "./smb-client.ts";
import { SmbNeighbors } from "./neighbors-source.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

function makeGuestServer(): {
  dial: (port: number) => SmbByteStream;
  files: Map<string, FileEntry & { _bytes?: Uint8Array }>;
} {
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
    write: (h, o, d) => host.write(h, o, d),
    setEndOfFile: (h, s) => host.setEndOfFile(h, s),
    setMtime: (h, m) => host.setBasicInfo(h, m),
    setDeleteOnClose: (h, f) => host.setDeleteOnClose(h, f),
    rename: (h, t, r) => host.rename(h, t, r),
    statHandle: (h) => host.statHandle(h),
    queryDirectory: (h, pat, o) => host.queryDirectory(h, pat, o),
    fsSpace: (_s, name) => host.fsSpace(name),
    closeHandle: (h, a) => host.closeHandle(h, a),
    closeSession: (k) => host.closeSessionHandles(k),
  };

  return {
    files: byPath,
    dial: (port) => {
      let stream: SmbByteStream | null = null;
      const mux = new SmbConnectionMux({
        directTcp: port === 445,
        backend,
        connId: "guest-1",
        send: (b) => {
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
  };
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
