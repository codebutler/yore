// Loopback integration tests: SmbClient <-> SmbConnectionMux (both SMB2/3 :445
// and SMB1 :139 NBT Session Service) plus hostile-server safety checks.

import { describe, expect, test } from "bun:test";
import type { FileEntry, WriteRecord } from "../../files.ts";
import { ShareHost, shareSpecs, type ShareVfs } from "./shares.ts";
import { ntPasswordHash } from "./ntlm.ts";
import {
  encodeSmb2Header,
  FSCTL,
  SMB2_FLAG,
  SMB2_GLOBAL_CAP,
  STYPE,
  type SmbServerBackend,
} from "./smb2.ts";
import { Smb2Link } from "./smb2-link.ts";
import { smb3Sealer } from "./smb3-keys.ts";
import { encodeDirectTcpFrame } from "./netbios.ts";
import { YoreError } from "../../../std/errors.ts";
import { SmbConnectionMux } from "./server-dispatch.ts";
import { connectSmbClient, type SmbByteStream, type SmbShareClient } from "./smb-client.ts";
import { SmbStatusError } from "./shares.ts";
import { NTSTATUS, SMB2_CMD } from "./types.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Makes a file there. */
async function upload(share: SmbShareClient, name: string, data: Uint8Array): Promise<void> {
  const file = await share.openWriter(name, "new");
  await file.write(0, data);
  await file.close();
}

function makeLoopbackPair(mux: SmbConnectionMux): SmbByteStream {
  let closed = false;
  const clientSide: SmbByteStream = {
    onData: null,
    onClose: null,
    send(bytes) {
      if (closed) return;
      queueMicrotask(() => {
        mux.pushBytes(bytes);
      });
    },
    close() {
      if (closed) return;
      closed = true;
      void mux.close(true);
      clientSide.onClose?.(false);
    },
  };
  return clientSide;
}

function makeTestBackend(): {
  backend: SmbServerBackend;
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
  seed("/Home/Shared", "folder");
  seed("/Home/Shared/Note.txt", "file", "loopback hello");

  const vfs: ShareVfs = {
    list: (path) =>
      Promise.resolve([...byPath.values()].filter((r) => r.parent === path && r.path !== path)),
    stat: (path) => Promise.resolve(byPath.get(path) ?? null),
    readBlob: (path) => {
      const r = byPath.get(path);
      if (!r) return Promise.reject(new Error("ENOENT"));
      return Promise.resolve(new Blob([r._bytes ? r._bytes.slice() : new Uint8Array(0)]));
    },
    async write(path, record: WriteRecord) {
      const bytes = new Uint8Array(
        await (record.blob instanceof Blob ? record.blob : new Blob([])).arrayBuffer(),
      );
      const id = `id-${String(nextId++)}`;
      const rec: FileEntry & { _bytes?: Uint8Array } = {
        id,
        name: path.slice(path.lastIndexOf("/") + 1),
        path,
        parent: path.slice(0, path.lastIndexOf("/")) || "/",
        type: "file",
        size: bytes.length,
        modifiedAt: 1_700_000_000_000,
        createdAt: 1_700_000_000_000,
        _bytes: bytes,
      };
      byId.set(id, rec);
      byPath.set(path, rec);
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
    shares: shareSpecs(["/Shared"], () => true, "/Home"),
    isShared: () => true,
  });

  const backend: SmbServerBackend = {
    serverName: "YORE",
    workgroup: "WORKGROUP",
    serverGuid: new Uint8Array(16).fill(0x77),
    comment: "Yore Desktop",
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
    flush: (h) => host.flush(h),
    closeHandle: (h, a) => host.closeHandle(h, a),
    closeSession: (k) => host.closeSessionHandles(k),
  };

  return { backend, files: byPath };
}

describe("Unified SMB Client <-> Server loopback", () => {
  test("SMB2/3 over Direct TCP :445 lists shares, lists directory, reads, writes, and renames", async () => {
    const { backend, files } = makeTestBackend();
    const client = await connectSmbClient({
      host: "10.0.2.1",
      serverName: "YORE",
      credentials: { kind: "guest" },
      connectTcp: (_host, port) => {
        if (port !== 445) return Promise.reject(new Error("refused"));
        let stream: SmbByteStream | null = null;
        const mux = new SmbConnectionMux({
          directTcp: true,
          backend,
          connId: "loop-smb2",
          send: (bytes) => {
            queueMicrotask(() => {
              stream?.onData?.(bytes);
            });
          },
        });
        stream = makeLoopbackPair(mux);
        return Promise.resolve(stream);
      },
    });

    expect(client.dialect).toBe("smb2");
    const shares = await client.listShares();
    expect(shares.some((s) => s.name === "Shared")).toBe(true);

    const share = await client.connectShare("Shared");
    const list = await share.listDir("");
    expect(list.map((e) => e.name)).toEqual(["Note.txt"]);

    const body = await share.readAll("Note.txt");
    expect(dec.decode(body)).toBe("loopback hello");

    await upload(share, "Upload.txt", enc.encode("uploaded by smb2 client"));
    expect(dec.decode(files.get("/Home/Shared/Upload.txt")?._bytes)).toBe(
      "uploaded by smb2 client",
    );

    await share.rename("Upload.txt", "Renamed.txt");
    expect(dec.decode(files.get("/Home/Shared/Renamed.txt")?._bytes)).toBe(
      "uploaded by smb2 client",
    );

    await share.disconnect();
    await client.close();
  });

  /** A server with a door, as others on the network see what goes by. */
  function watched(
    change: (frame: Uint8Array) => void = () => {},
    changeAsked: (frame: Uint8Array) => void = () => {},
    isStrict = true,
  ) {
    const { backend } = makeTestBackend();
    const seen: Uint8Array[] = [];
    const asked: Uint8Array[] = [];
    const connect = (password: string) =>
      connectSmbClient({
        host: "10.0.2.1",
        serverName: "YORE",
        credentials: { kind: "user", user: "ada", password },
        forceDialect: "smb2",
        isStrict,
        timeoutMs: 1000,
        connectTcp: () => {
          let stream: SmbByteStream | null = null;
          const mux = new SmbConnectionMux({
            directTcp: true,
            backend,
            connId: "loop-sealed",
            door: {
              passwordOf: (user) => (user === "ada" ? ntPasswordHash("correct horse") : null),
              refused: () => Promise.resolve(),
            },
            send: (bytes) => {
              const frame = new Uint8Array(bytes);
              change(frame);
              seen.push(frame);
              queueMicrotask(() => {
                stream?.onData?.(frame);
              });
            },
          });
          const pair = makeLoopbackPair(mux);
          const send = pair.send.bind(pair);
          pair.send = (bytes) => {
            const frame = new Uint8Array(bytes);
            changeAsked(frame);
            asked.push(frame);
            send(frame);
          };
          stream = pair;
          return Promise.resolve(stream);
        },
      });
    return { connect, seen, asked };
  }
  /** A request to say again how the connection began. */
  const isAgain = (frame: Uint8Array) =>
    frame.length > 76 &&
    new DataView(frame.buffer).getUint32(4 + 64 + 4, true) === FSCTL.VALIDATE_NEGOTIATE_INFO;
  const isSealed = (frame: Uint8Array) => frame[4] === 0xfd;

  test("a server that wants encryption gets it, and nobody between can read a file", async () => {
    const { connect, seen, asked } = watched();
    expect(connect("wrong")).rejects.toBeInstanceOf(SmbStatusError);
    seen.length = 0;
    const client = await connect("correct horse");
    expect(seen.some(isSealed)).toBe(false);
    // It says of itself that it can, too: Samba seals with nobody who does not.
    expect((asked[0]?.[4 + 64 + 8] ?? 0) & SMB2_GLOBAL_CAP.ENCRYPTION).not.toBe(0);
    seen.length = 0;
    const share = await client.connectShare("Shared");
    expect(dec.decode(await share.readAll("Note.txt"))).toBe("loopback hello");
    expect(seen.length).toBeGreaterThan(2);
    expect(seen.every(isSealed)).toBe(true);
    expect(seen.some((frame) => dec.decode(frame).includes("loopback hello"))).toBe(false);
    await client.close();
  });

  test("an answer somebody between has changed ends the connection", async () => {
    let isChanging = false;
    const { connect } = watched((frame) => {
      const last = frame.length - 1;
      if (isChanging) frame[last] = (frame[last] ?? 0) ^ 1;
    });
    const client = await connect("correct horse");
    const share = await client.connectShare("Shared");
    isChanging = true;
    expect(share.readAll("Note.txt")).rejects.toMatchObject({ code: "EACCES" });
    expect(client.isOver?.()).toBe(true);
  });

  test("a beginning somebody between has changed lets nobody in", () => {
    let frames = 0;
    // (The time in the server's first answer, which nothing else looks at.)
    const { connect } = watched((frame) => {
      if (frames++ === 0) frame[4 + 64 + 40] = (frame[4 + 64 + 40] ?? 0) ^ 1;
    });
    expect(connect("correct horse")).rejects.toMatchObject({ code: "EACCES" });
  });

  test("somebody between who takes the newest version out is found out", async () => {
    let frames = 0;
    // (The fifth version offered is 3.1.1; it becomes 3.0.2 once more.)
    const { connect, asked } = watched(undefined, (frame) => {
      if (frames++ > 0) return;
      const view = new DataView(frame.buffer);
      expect(view.getUint16(4 + 64 + 36 + 8, true)).toBe(0x0311);
      view.setUint16(4 + 64 + 36 + 8, 0x0302, true);
    });
    const client = await connect("correct horse");
    expect(client.connectShare("Shared")).rejects.toBeInstanceOf(YoreError);
    expect(asked.some(isAgain)).toBe(true);
    expect(client.isOver?.()).toBe(true);
  });

  test("a server that speaks no newer version is asked once, and believed", async () => {
    const { connect, asked } = watched(undefined, undefined, false);
    const client = await connect("correct horse");
    expect(asked.some(isAgain)).toBe(false);
    await client.listShares();
    const share = await client.connectShare("Shared");
    expect(dec.decode(await share.readAll("Note.txt"))).toBe("loopback hello");
    expect(asked.filter(isAgain)).toHaveLength(1);
    await client.close();
  });

  test("a sealed answer that the session is over ends the connection", () => {
    const keys = {
      signing: new Uint8Array(16).fill(1),
      fromClient: new Uint8Array(16).fill(2),
      fromServer: new Uint8Array(16).fill(3),
    };
    const seal = smb3Sealer(keys.fromServer, 5n);
    const stream: SmbByteStream = {
      onData: null,
      onClose: null,
      close: () => {},
      send: () => {
        const over = encodeSmb2Header({
          command: SMB2_CMD.ECHO,
          status: NTSTATUS.NETWORK_SESSION_EXPIRED,
          flags: SMB2_FLAG.SERVER_TO_REDIR,
          messageId: 0n,
          sessionId: 5n,
        });
        void seal(over).then((frame) => stream.onData?.(encodeDirectTcpFrame(frame)));
      },
    };
    const link = new Smb2Link(stream, 1000);
    link.secure({ dialect: 0x0311, sessionId: 5n, keys });
    link.seal();
    const echo = encodeSmb2Header({ command: SMB2_CMD.ECHO, messageId: 0n, sessionId: 5n });
    expect(link.call(echo)).rejects.toMatchObject({ status: NTSTATUS.NETWORK_SESSION_EXPIRED });
    expect(link.isOver).toBe(true);
  });

  test("Automatic fallback to SMB1 over NetBIOS Session :139 when :445 is refused (Win95/98/ME)", async () => {
    const { backend, files } = makeTestBackend();
    const client = await connectSmbClient({
      host: "10.0.2.100",
      serverName: "YORE",
      credentials: { kind: "guest" },
      connectTcp: (_host, port) => {
        if (port === 445) return Promise.reject(new Error("ECONNREFUSED"));
        let stream: SmbByteStream | null = null;
        const mux = new SmbConnectionMux({
          directTcp: false,
          backend,
          connId: "loop-smb1",
          send: (bytes) => {
            queueMicrotask(() => {
              stream?.onData?.(bytes);
            });
          },
        });
        stream = makeLoopbackPair(mux);
        return Promise.resolve(stream);
      },
    });

    expect(client.dialect).toBe("smb1");
    expect(client.port).toBe(139);
    const shares = await client.listShares();
    expect(shares.some((s) => s.name === "Shared")).toBe(true);

    const share = await client.connectShare("Shared");
    const list = await share.listDir("");
    expect(list.map((e) => e.name)).toEqual(["Note.txt"]);
    expect(dec.decode(await share.readAll("Note.txt"))).toBe("loopback hello");

    await upload(share, "FromClient.txt", enc.encode("smb1 payload"));
    expect(dec.decode(files.get("/Home/Shared/FromClient.txt")?._bytes)).toBe("smb1 payload");
    expect((await share.stat("FromClient.txt"))?.size).toBe(12);
    expect(await share.stat("Client.txt")).toBeNull();
    const long = new Uint8Array(40_000).map((_, at) => at % 251);
    await upload(share, "Long.bin", long);
    expect(await share.readAll("Long.bin")).toEqual(long);

    await share.disconnect();
    await client.close();
  });

  test("Windows 95's word for a file that is not there is not an error", async () => {
    const { backend } = makeTestBackend();
    let dos = 0;
    const client = await connectSmbClient({
      host: "10.0.2.100",
      serverName: "YORE",
      credentials: { kind: "guest" },
      connectTcp: (_host, port) => {
        if (port === 445) return Promise.reject(new Error("ECONNREFUSED"));
        let stream: SmbByteStream | null = null;
        const mux = new SmbConnectionMux({
          directTcp: false,
          backend,
          connId: "loop-dos",
          send: (sent) => {
            const bytes = sent.slice();
            const view = new DataView(bytes.buffer);
            // A search's answer (TRANSACTION2), after the four bytes of NetBIOS.
            const failed = bytes[4] === 0xff && bytes[8] === 0x32 && view.getUint32(9, true) !== 0;
            if (failed && dos) view.setUint32(9, dos, true);
            queueMicrotask(() => {
              stream?.onData?.(bytes);
            });
          },
        });
        stream = makeLoopbackPair(mux);
        return Promise.resolve(stream);
      },
    });
    const share = await client.connectShare("Shared");
    for (dos of [0, 0x00020001, 0x00120001]) expect(await share.stat("new.txt")).toBeNull();
    dos = 0x00050001; // ERRnoaccess
    expect(await share.stat("new.txt").catch(() => "refused")).toBe("refused");
    await client.close();
  });

  test("SMB1 sends a name as it is, or refuses it", async () => {
    const { backend } = makeTestBackend();
    let sent = 0;
    const open = (unicode: boolean) =>
      connectSmbClient({
        host: "10.0.2.100",
        serverName: "YORE",
        credentials: { kind: "guest" },
        connectTcp: (_host, port) => {
          if (port === 445) return Promise.reject(new Error("ECONNREFUSED"));
          let stream: SmbByteStream | null = null;
          const mux = new SmbConnectionMux({
            directTcp: false,
            backend,
            connId: `loop-names-${String(unicode)}`,
            send: (answer) => {
              const bytes = answer.slice();
              // The capabilities of a NEGOTIATE answer, after NetBIOS's four bytes.
              const at = 4 + 33 + 19;
              if (!unicode && bytes[4] === 0xff && bytes[8] === 0x72)
                bytes[at] = (bytes[at] ?? 0) & ~0x04;
              queueMicrotask(() => {
                stream?.onData?.(bytes);
              });
            },
          });
          const pair = makeLoopbackPair(mux);
          stream = {
            ...pair,
            send(bytes) {
              sent++;
              pair.send(bytes);
            },
          };
          return Promise.resolve(stream);
        },
      });
    const data = enc.encode("x");
    const client = await open(true);
    const share = await client.connectShare("Shared");
    const names = async () => (await share.listDir("")).map((file) => file.name).sort();
    await upload(share, "\u00e5.txt", data);
    await upload(share, "\u65e5.txt", data);
    expect(await names()).toEqual(["Note.txt", "\u00e5.txt", "\u65e5.txt"]);
    expect((await share.stat("\u65e5.txt"))?.name).toBe("\u65e5.txt");
    expect(dec.decode(await share.readAll("\u65e5.txt"))).toBe("x");
    await share.rename("\u65e5.txt", "\u6708.txt");
    expect(await names()).toEqual(["Note.txt", "\u00e5.txt", "\u6708.txt"]);
    await share.remove("\u6708.txt");
    expect(await names()).toEqual(["Note.txt", "\u00e5.txt"]);
    // One name is never several files.
    expect(await share.remove("*.txt").catch((e: unknown) => e)).toMatchObject({ code: "EINVAL" });

    // Windows 95: one byte for a letter, in a character set of its own.
    const old = await open(false);
    const there = await old.connectShare("Shared");
    expect((await there.stat("\u00e5.txt"))?.name).toBe("\u00e5.txt");
    expect(dec.decode(await there.readAll("\u00e5.txt"))).toBe("x");
    expect(await there.stat("\u65e5.txt")).toBeNull();
    const refused: (() => Promise<unknown>)[] = [
      () => there.readAll("\u65e5.txt"),
      () => there.readRange("\u65e5.txt", 0, 1),
      () => upload(there, "\u65e5.txt", data),
      () => there.remove("\u65e5.txt"),
      () => there.remove("\u65e5", true),
      () => there.rename("\u65e5.txt", "a.txt"),
      () => there.rename("a.txt", "\u65e5.txt"),
      () => there.rename("a.txt", "\u00f8.txt"),
      () => there.mkdir("\u65e5"),
      () => there.mkdir("\u00f8"),
      () => there.listDir("\u65e5"),
    ];
    const before = sent;
    for (const act of refused) {
      const failure = await act().catch((e: unknown) => e);
      expect(failure).toMatchObject({ code: act === refused[0] ? "ENOENT" : "EINVAL" });
    }
    expect(sent).toBe(before);
    // A new file's letter would be another there: it looks, and does not write.
    expect(await upload(there, "\u00f8.txt", data).catch((e: unknown) => e)).toMatchObject({
      code: "EINVAL",
    });
    expect(await names()).toEqual(["Note.txt", "\u00e5.txt"]);
    await old.close();
    await client.close();
  });

  test("a server that says at the close that it had no room is heard", async () => {
    const { backend } = makeTestBackend();
    let full = false;
    for (const wanted of [445, 139]) {
      const client = await connectSmbClient({
        host: "10.0.2.1",
        serverName: "YORE",
        credentials: { kind: "guest" },
        connectTcp: (_host, port) => {
          if (port !== wanted) return Promise.reject(new Error("ECONNREFUSED"));
          let stream: SmbByteStream | null = null;
          const mux = new SmbConnectionMux({
            directTcp: wanted === 445,
            backend: {
              ...backend,
              closeHandle: async (handle, aborted) => {
                const closed = await backend.closeHandle(handle, aborted);
                if (full) throw new SmbStatusError(NTSTATUS.DISK_FULL, "full");
                return closed;
              },
            },
            connId: `loop-full-${String(wanted)}`,
            send: (bytes) => {
              queueMicrotask(() => {
                stream?.onData?.(bytes);
              });
            },
          });
          stream = makeLoopbackPair(mux);
          return Promise.resolve(stream);
        },
      });
      const share = await client.connectShare("Shared");
      full = true;
      const failure = await upload(share, `${String(wanted)}.txt`, enc.encode("x")).catch(
        (e: unknown) => e,
      );
      expect(failure).toBeInstanceOf(SmbStatusError);
      full = false;
      await client.close();
    }
  });

  test("a server that says it took more than it was sent is not believed", async () => {
    const { backend } = makeTestBackend();
    for (const wanted of [445, 139]) {
      const client = await connectSmbClient({
        host: "10.0.2.1",
        serverName: "YORE",
        credentials: { kind: "guest" },
        connectTcp: (_host, port) => {
          if (port !== wanted) return Promise.reject(new Error("ECONNREFUSED"));
          let stream: SmbByteStream | null = null;
          const mux = new SmbConnectionMux({
            directTcp: wanted === 445,
            backend: {
              ...backend,
              write: async (handle, offset, data) =>
                (await backend.write(handle, offset, data)) + 1,
            },
            connId: `loop-more-${String(wanted)}`,
            send: (bytes) => {
              queueMicrotask(() => {
                stream?.onData?.(bytes);
              });
            },
          });
          stream = makeLoopbackPair(mux);
          return Promise.resolve(stream);
        },
      });
      const share = await client.connectShare("Shared");
      const failure = await upload(share, `more-${String(wanted)}.txt`, enc.encode("abc")).catch(
        (e: unknown) => e,
      );
      expect(failure).toMatchObject({ code: "EIO" });
      await client.close();
    }
  });

  /** A client of `backend` that speaks SMB1. */
  const smb1ClientOf = (backend: SmbServerBackend) =>
    connectSmbClient({
      host: "10.0.2.1",
      serverName: "YORE",
      credentials: { kind: "guest" },
      connectTcp: (_host, port) => {
        if (port !== 139) return Promise.reject(new Error("ECONNREFUSED"));
        let stream: SmbByteStream | null = null;
        const mux = new SmbConnectionMux({
          directTcp: false,
          backend,
          connId: "loop-smb1",
          send: (bytes) => {
            queueMicrotask(() => {
              stream?.onData?.(bytes);
            });
          },
        });
        stream = makeLoopbackPair(mux);
        return Promise.resolve(stream);
      },
    });

  test("the end of a file told as a DOS error is the end, and no other DOS error is", async () => {
    const { backend } = makeTestBackend();
    let says = 0x00260001; // ERRDOS, ERRhandleEOF
    const client = await smb1ClientOf({
      ...backend,
      read: (handle, offset, length) =>
        offset >= 14
          ? Promise.reject(new SmbStatusError(says, "a DOS error"))
          : backend.read(handle, offset, length),
    });
    const share = await client.connectShare("Shared");
    expect(await share.readRange("Note.txt", 14, 10)).toHaveLength(0);
    says = 0x001f0001; // ERRDOS, ERRgeneral
    expect(await share.readRange("Note.txt", 14, 10).catch((e: unknown) => e)).toMatchObject({
      status: says,
    });
    await client.close();
  });

  test("a file is as long as the server says when it is opened, not in its listing", async () => {
    const { backend } = makeTestBackend();
    let behind = 6;
    const client = await smb1ClientOf({
      ...backend,
      queryDirectory: async (handle, pattern, opts) =>
        (await backend.queryDirectory(handle, pattern, opts)).map((entry) =>
          entry.isDir ? entry : { ...entry, size: entry.size - behind },
        ),
    });
    const share = await client.connectShare("Shared");
    for (behind of [6, -6, 0]) {
      expect(await share.sizeOf("Note.txt")).toBe(14);
      expect(await share.stat("Note.txt")).toMatchObject({ name: "Note.txt", size: 14 });
      expect(dec.decode(await share.readAll("Note.txt"))).toBe("loopback hello");
    }
    expect(await share.sizeOf("None.txt")).toBeNull();
    await client.close();
  });

  test("a file whose length the server does not say is not read as a whole", async () => {
    // The open says too little, as its 32 bits do of a file of 4 GB and more.
    const { backend } = makeTestBackend();
    let behind = 0;
    const client = await smb1ClientOf({
      ...backend,
      open: async (request) => {
        const opened = await backend.open(request);
        return opened.stat.isDir ? opened : { ...opened, stat: { ...opened.stat, size: 0 } };
      },
      queryDirectory: async (handle, pattern, opts) =>
        (await backend.queryDirectory(handle, pattern, opts)).map((entry) =>
          entry.isDir ? entry : { ...entry, size: entry.size - behind },
        ),
    });
    const share = await client.connectShare("Shared");
    // The listing's is right.
    expect(dec.decode(await share.readAll("Note.txt"))).toBe("loopback hello");
    behind = 6;
    expect(await share.sizeOf("Note.txt").catch((e: unknown) => e)).toMatchObject({ code: "EIO" });
    expect(await share.readAll("Note.txt").catch((e: unknown) => e)).toMatchObject({ code: "EIO" });
    expect(await share.stat("Note.txt")).toMatchObject({ size: 8 });
    await client.close();
  });

  test("an error in the middle of a file is not its end", async () => {
    const { backend, files } = makeTestBackend();
    const long = new Uint8Array(200_000).map((_, at) => at % 251);
    let broken = false;
    for (const wanted of [445, 139]) {
      const client = await connectSmbClient({
        host: "10.0.2.1",
        serverName: "YORE",
        credentials: { kind: "guest" },
        connectTcp: (_host, port) => {
          if (port !== wanted) return Promise.reject(new Error("ECONNREFUSED"));
          let stream: SmbByteStream | null = null;
          const mux = new SmbConnectionMux({
            directTcp: wanted === 445,
            backend: {
              ...backend,
              read: (handle, offset, length) =>
                broken && offset >= 100_000
                  ? Promise.reject(new SmbStatusError(NTSTATUS.ACCESS_DENIED, "bad sector"))
                  : backend.read(handle, offset, length),
            },
            connId: `loop-broken-${String(wanted)}`,
            send: (bytes) => {
              queueMicrotask(() => {
                stream?.onData?.(bytes);
              });
            },
          });
          stream = makeLoopbackPair(mux);
          return Promise.resolve(stream);
        },
      });
      const share = await client.connectShare("Shared");
      if (!files.has("/Home/Shared/Film.bin")) await upload(share, "Film.bin", long);
      expect(await share.readRange("Film.bin", 0, long.length)).toEqual(long);
      expect(await share.readRange("Film.bin", long.length, 10)).toHaveLength(0);
      broken = true;
      for (const from of [0, 150_000])
        expect(
          await share.readRange("Film.bin", from, long.length).catch((e: unknown) => e),
        ).toBeInstanceOf(SmbStatusError);
      broken = false;
      await client.close();
    }
  });

  test("Hostile server sending oversized frame fails cleanly without hanging", async () => {
    let failed = false;
    try {
      await connectSmbClient({
        host: "10.0.2.99",
        serverName: "EVIL",
        credentials: { kind: "guest" },
        forceDialect: "smb2",
        timeoutMs: 300,
        connectTcp: () => {
          const s: SmbByteStream = {
            onData: null,
            onClose: null,
            send() {
              // Claim a 10 MiB Direct TCP frame (exceeds 1 MiB cap)
              queueMicrotask(() => {
                s.onData?.(Uint8Array.from([0x00, 0x98, 0x96, 0x80]));
              });
            },
            close() {},
          };
          return Promise.resolve(s);
        },
      });
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
  });
});
