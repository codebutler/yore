import { afterEach, describe, expect, test } from "bun:test";
import { decode, encode, E, P9 } from "../../../../vendor/linux-wasm/runtime/ninep/protocol.ts";
import { IDENTITY_YORE, toIpv6 } from "../../vnet/internal/yore6-addr.ts";
import { NINEP_TCP_PORT } from "../../vnet/internal/ninep-tcp.ts";
import { createNinePFramer } from "../../vnet/internal/ninep-tcp.ts";
import type { ProxyConn } from "../../vnet/internal/proxy/types.ts";
import {
  handleConnection,
  listDnsNames,
  PEER_NINEP_PORT,
  resolvePeerForYore6,
  setNetFsProxyFacadeForTests,
} from "./proxy.ts";
import { MAX_BYTES } from "./protocol.ts";
import {
  bodyToBytes,
  createPeerNinePVfs,
  type NetFsProxyEntry,
  type NetFsProxyFacade,
} from "./proxy-vfs.ts";

const KEY_SELF = "1111111111111111111111111111111111111111111111111111111111111111";
const KEY_ALICE = "a1b2c3d4e5f6789012345678abcdef01fedcba9876543210abcdef0123456789";
const KEY_BOB = "b2c3d4e5f6789012345678abcdef0123fedcba9876543210abcdef0123456789";
// Shares the first 8 bytes (64 bits) with KEY_ALICE to test truncated-address collision handling.
const KEY_COLLIDE = "a1b2c3d4e5f67890000000000000000000000000000000000000000000000000";

function makeMemoryFacade(
  filesByPeer: Record<string, Record<string, NetFsProxyEntry>>,
  opts: {
    peers?: { pubkey: string; hostname: string }[];
    own?: { pubkey: string; hostname: string };
  } = {},
): { facade: NetFsProxyFacade; writes: { pubkey: string; path: string; body: string }[] } {
  const writes: { pubkey: string; path: string; body: string }[] = [];
  const store = new Map<string, Map<string, NetFsProxyEntry>>();
  for (const [pk, tree] of Object.entries(filesByPeer)) {
    const map = new Map<string, NetFsProxyEntry>();
    for (const [p, entry] of Object.entries(tree)) {
      map.set(p, { ...entry });
    }
    store.set(pk.toLowerCase(), map);
  }

  const facade: NetFsProxyFacade = {
    ownIdentity: () => opts.own ?? { pubkey: KEY_SELF, hostname: "MyPC" },
    getPeers: () => opts.peers ?? [{ pubkey: KEY_ALICE, hostname: "Alice" }],
    list(pubkey, remotePath) {
      const map = store.get(pubkey.toLowerCase());
      if (!map) return Promise.resolve([]);
      const prefix = remotePath === "/" ? "/" : `${remotePath}/`;
      const out: NetFsProxyEntry[] = [];
      for (const [p, entry] of map) {
        if (p === remotePath) continue;
        if (remotePath === "/") {
          if (p.startsWith("/") && !p.slice(1).includes("/")) out.push(entry);
        } else if (p.startsWith(prefix) && !p.slice(prefix.length).includes("/")) {
          out.push(entry);
        }
      }
      return Promise.resolve(out);
    },
    stat(pubkey, remotePath) {
      const map = store.get(pubkey.toLowerCase());
      return Promise.resolve(map?.get(remotePath) ?? null);
    },
    read(pubkey, remotePath) {
      const map = store.get(pubkey.toLowerCase());
      return Promise.resolve(map?.get(remotePath) ?? null);
    },
    write(pubkey, remotePath, record) {
      const map = store.get(pubkey.toLowerCase());
      if (!map) return Promise.reject(Object.assign(new Error("EOFFLINE"), { code: "EIO" }));
      if (map.has(remotePath))
        return Promise.reject(Object.assign(new Error("EEXIST"), { code: "EEXIST" }));
      const body = typeof record.body === "string" ? record.body : "";
      const name = remotePath.slice(remotePath.lastIndexOf("/") + 1);
      map.set(remotePath, { name, type: "page", path: remotePath, body, modifiedAt: Date.now() });
      writes.push({ pubkey: pubkey.toLowerCase(), path: remotePath, body });
      return Promise.resolve({ path: remotePath });
    },
  };
  return { facade, writes };
}

/** Build an in-memory duplex TcpConn pair for driving a 9P client against handleConnection. */
function makeNinePClientPair(destAddr: string) {
  let c2sCtrl!: ReadableStreamDefaultController<Uint8Array>;
  const c2s = new ReadableStream<Uint8Array>({
    start(ctrl) {
      c2sCtrl = ctrl;
    },
  });

  const replies: Uint8Array[] = [];
  const waiters: Array<(frame: Uint8Array) => void> = [];
  const framer = createNinePFramer(
    (frame) => {
      const waiter = waiters.shift();
      if (waiter) waiter(frame);
      else replies.push(frame);
    },
    (reason) => {
      throw new Error(`test client framing error: ${reason}`);
    },
  );

  let closed = false;
  const s2c = new WritableStream<Uint8Array>({
    write(chunk) {
      framer(chunk);
    },
    close() {
      closed = true;
    },
  });

  const conn: ProxyConn = {
    peerKey: "",
    port: PEER_NINEP_PORT,
    protocol: "9p",
    destAddr,
    ownSide: true,
    socket: {
      readable: c2s,
      writable: s2c,
      local: { address: destAddr, port: PEER_NINEP_PORT },
      remote: { address: "fdcb:a000::2", port: 51000 },
    },
  };

  const done = handleConnection(conn);

  async function rpc(tag: number, msg: Parameters<typeof encode>[0]) {
    const bytes = encode({ ...msg, tag });
    c2sCtrl.enqueue(bytes);
    const frame =
      replies.shift() ??
      (await new Promise<Uint8Array>((resolve) => {
        waiters.push(resolve);
      }));
    return decode(frame);
  }

  async function close() {
    if (!closed) {
      try {
        c2sCtrl.close();
      } catch {
        /* already closed */
      }
    }
    await done;
  }

  return { conn, rpc, close };
}

afterEach(() => {
  setNetFsProxyFacadeForTests(null);
});

describe("net-fs 9P proxy plugin (M8.1)", () => {
  test("uses port 5640 distinct from local gateway VFS 9P port 564", () => {
    expect(PEER_NINEP_PORT).toBe(5640);
    expect(PEER_NINEP_PORT).not.toBe(NINEP_TCP_PORT);
  });

  test("bodyToBytes decodes plain UTF-8 text and base64 data URLs", () => {
    const plain = bodyToBytes("hello world");
    expect(new TextDecoder().decode(plain.bytes)).toBe("hello world");
    expect(plain.mime).toBe("text/plain; charset=utf-8");

    const dataUrl = bodyToBytes(`data:image/png;base64,${btoa("PNGDATA")}`);
    expect(new TextDecoder().decode(dataUrl.bytes)).toBe("PNGDATA");
    expect(dataUrl.mime).toBe("image/png");
  });

  test("yore6 mount lists, reads, and writes a peer's shared folder over 9P2000.L", async () => {
    const { facade, writes } = makeMemoryFacade({
      [KEY_ALICE]: {
        "/Shared": { name: "Shared", type: "folder", path: "/Shared", modifiedAt: 1000 },
        "/Shared/readme.txt": {
          name: "readme.txt",
          type: "page",
          path: "/Shared/readme.txt",
          body: "hello from alice",
          modifiedAt: 2000,
        },
      },
    });
    setNetFsProxyFacadeForTests(facade);

    const dest = toIpv6(IDENTITY_YORE, KEY_ALICE);
    const client = makeNinePClientPair(dest);

    const rver = await client.rpc(0xffff, { type: P9.Tversion, msize: 65536, version: "9P2000.L" });
    expect(rver.type).toBe(P9.Rversion);

    const ratt = await client.rpc(1, {
      type: P9.Tattach,
      fid: 1,
      afid: 0xffffffff,
      uname: "guest",
      aname: "/",
      n_uname: 0,
    });
    expect(ratt.type).toBe(P9.Rattach);
    expect(client.conn.peerKey).toBe(KEY_ALICE);

    // Walk to /Shared/readme.txt and read it.
    const rwalk = await client.rpc(2, {
      type: P9.Twalk,
      fid: 1,
      newfid: 2,
      wnames: ["Shared", "readme.txt"],
    });
    expect(rwalk.type).toBe(P9.Rwalk);

    const ropen = await client.rpc(3, { type: P9.Tlopen, fid: 2, flags: 0 });
    expect(ropen.type).toBe(P9.Rlopen);

    const rread = await client.rpc(4, { type: P9.Tread, fid: 2, offset: 0, count: 4096 });
    expect(rread.type).toBe(P9.Rread);
    if (rread.type === P9.Rread) {
      expect(new TextDecoder().decode(rread.data)).toBe("hello from alice");
    }

    // Create and write a new file inside /Shared via Tlcreate -> Twrite -> Tclunk.
    const rwalkDir = await client.rpc(5, {
      type: P9.Twalk,
      fid: 1,
      newfid: 3,
      wnames: ["Shared"],
    });
    expect(rwalkDir.type).toBe(P9.Rwalk);

    const rcreate = await client.rpc(6, {
      type: P9.Tlcreate,
      fid: 3,
      name: "drop.txt",
      flags: 2,
      mode: 0o644,
      gid: 0,
    });
    expect(rcreate.type).toBe(P9.Rlcreate);

    const payload = new TextEncoder().encode("dropped via 9p");
    const rwrite = await client.rpc(7, { type: P9.Twrite, fid: 3, offset: 0, data: payload });
    expect(rwrite.type).toBe(P9.Rwrite);

    const rclunk = await client.rpc(8, { type: P9.Tclunk, fid: 3 });
    expect(rclunk.type).toBe(P9.Rclunk);
    expect(writes).toEqual([
      { pubkey: KEY_ALICE, path: "/Shared/drop.txt", body: "dropped via 9p" },
    ]);

    // Remote mkdir is read-only -> EROFS.
    const rwalkDir2 = await client.rpc(9, {
      type: P9.Twalk,
      fid: 1,
      newfid: 4,
      wnames: ["Shared"],
    });
    expect(rwalkDir2.type).toBe(P9.Rwalk);
    const rmkdir = await client.rpc(10, {
      type: P9.Tmkdir,
      dfid: 4,
      name: "sub",
      mode: 0o755,
      gid: 0,
    });
    expect(rmkdir.type).toBe(P9.Rlerror);
    if (rmkdir.type === P9.Rlerror) {
      expect(rmkdir.ecode).toBe(E.ROFS);
    }

    expect(listDnsNames().some((n) => n.pubkey === KEY_ALICE)).toBe(true);
    await client.close();
  });

  test("what is not text is refused at the write, not sent as other bytes", async () => {
    const { facade, writes } = makeMemoryFacade({ [KEY_ALICE]: {} });
    const vfs = createPeerNinePVfs(facade, KEY_ALICE);
    const open = async (path: string) => {
      const writer = await vfs.openWrite?.(path, {
        append: false,
        versioning: false,
        deferPersistence: true,
      });
      if (!writer) throw new Error("no writer");
      return writer;
    };
    const code = (work: Promise<unknown>) =>
      work.then(
        () => "",
        (error: unknown) => (error as { code?: string }).code,
      );
    const enc = new TextEncoder();

    // A letter may be cut between two writes.
    const text = await open("/Shared/a.txt");
    const bytes = enc.encode("\uFEFFdrôle");
    for (const byte of bytes) await text.write(Uint8Array.of(byte));
    expect(text.size).toBe(bytes.length);
    await text.close();
    expect(writes.map((one) => one.body)).toEqual(["\uFEFFdrôle"]);

    for (const [content, why] of [
      [Uint8Array.of(0x89, 0x50, 0x4e, 0x47), "ENOTSUP"],
      [Uint8Array.of(65, 0, 66), "ENOTSUP"],
      [enc.encode("data:,x"), "ENOTSUP"],
      [new Uint8Array(MAX_BYTES + 1).fill(65), "ETOOBIG"],
    ] as const) {
      const writer = await open("/Shared/b");
      expect(await code(writer.write(content))).toBe(why);
      expect(await code(writer.write(enc.encode("more")))).toBe(why);
      expect(await code(writer.close())).toBe(why);
      const blob = new Blob([content]);
      expect(await code(Promise.resolve(vfs.write("/Shared/c", { type: "file", blob })))).toBe(why);
    }
    const cut = await open("/Shared/d");
    await cut.write(bytes.slice(0, 6));
    expect(await code(cut.close())).toBe("ENOTSUP");
    expect(writes).toHaveLength(1);
  });

  test("yore6 Tattach verifies explicit pubkey aname and rejects mismatch with EACCES", async () => {
    const { facade } = makeMemoryFacade(
      {
        [KEY_ALICE]: {
          "/Shared": { name: "Shared", type: "folder", path: "/Shared", modifiedAt: 1000 },
        },
      },
      // Peer is NOT in the roster (cold rendezvous / direct key mount).
      { peers: [] },
    );
    setNetFsProxyFacadeForTests(facade);

    const dest = toIpv6(IDENTITY_YORE, KEY_ALICE);
    const client = makeNinePClientPair(dest);

    await client.rpc(0xffff, { type: P9.Tversion, msize: 65536, version: "9P2000.L" });

    // Mismatched key in aname must be rejected with EACCES.
    const badAttach = await client.rpc(1, {
      type: P9.Tattach,
      fid: 1,
      afid: 0xffffffff,
      uname: "guest",
      aname: KEY_BOB,
      n_uname: 0,
    });
    expect(badAttach.type).toBe(P9.Rlerror);
    if (badAttach.type === P9.Rlerror) {
      expect(badAttach.ecode).toBe(E.ACCES);
    }

    // Matching full key in aname succeeds even when roster is empty.
    const goodAttach = await client.rpc(2, {
      type: P9.Tattach,
      fid: 1,
      afid: 0xffffffff,
      uname: "guest",
      aname: KEY_ALICE,
      n_uname: 0,
    });
    expect(goodAttach.type).toBe(P9.Rattach);
    expect(client.conn.peerKey).toBe(KEY_ALICE);
    await client.close();
  });

  test("ambiguous truncated yore6 hint resolves to null (never guesses a peer)", () => {
    const { facade } = makeMemoryFacade(
      {},
      {
        peers: [
          { pubkey: KEY_ALICE, hostname: "Alice" },
          { pubkey: KEY_COLLIDE, hostname: "Eve" },
        ],
      },
    );
    expect(resolvePeerForYore6(facade, toIpv6(IDENTITY_YORE, KEY_ALICE))).toBeNull();
  });

  test("IPv4 gateway mount exposes multi-peer /Neighbors root and per-peer aname", async () => {
    const { facade } = makeMemoryFacade(
      {
        [KEY_SELF]: {
          "/Shared": { name: "Shared", type: "folder", path: "/Shared", modifiedAt: 100 },
        },
        [KEY_ALICE]: {
          "/Shared": { name: "Shared", type: "folder", path: "/Shared", modifiedAt: 200 },
          "/Shared/hello.md": {
            name: "hello.md",
            type: "page",
            path: "/Shared/hello.md",
            body: "gateway ok",
            modifiedAt: 300,
          },
        },
      },
      {
        own: { pubkey: KEY_SELF, hostname: "MyPC" },
        peers: [{ pubkey: KEY_ALICE, hostname: "Alice" }],
      },
    );
    setNetFsProxyFacadeForTests(facade);

    const client = makeNinePClientPair("10.0.2.1");
    await client.rpc(0xffff, { type: P9.Tversion, msize: 65536, version: "9P2000.L" });

    // Attach at "/" and walk /Alice/Shared/hello.md.
    const ratt = await client.rpc(1, {
      type: P9.Tattach,
      fid: 1,
      afid: 0xffffffff,
      uname: "guest",
      aname: "/",
      n_uname: 0,
    });
    expect(ratt.type).toBe(P9.Rattach);

    const rwalk = await client.rpc(2, {
      type: P9.Twalk,
      fid: 1,
      newfid: 2,
      wnames: ["Alice", "Shared", "hello.md"],
    });
    expect(rwalk.type).toBe(P9.Rwalk);

    const ropen = await client.rpc(3, { type: P9.Tlopen, fid: 2, flags: 0 });
    expect(ropen.type).toBe(P9.Rlopen);

    const rread = await client.rpc(4, { type: P9.Tread, fid: 2, offset: 0, count: 4096 });
    expect(rread.type).toBe(P9.Rread);
    if (rread.type === P9.Rread) {
      expect(new TextDecoder().decode(rread.data)).toBe("gateway ok");
    }

    // Also attach directly with aname=<pubkey> on gateway IPv4.
    const rattKey = await client.rpc(5, {
      type: P9.Tattach,
      fid: 10,
      afid: 0xffffffff,
      uname: "guest",
      aname: KEY_ALICE,
      n_uname: 0,
    });
    expect(rattKey.type).toBe(P9.Rattach);

    const rwalkKey = await client.rpc(6, {
      type: P9.Twalk,
      fid: 10,
      newfid: 11,
      wnames: ["Shared", "hello.md"],
    });
    expect(rwalkKey.type).toBe(P9.Rwalk);

    await client.close();
  });
});
