// Tests for SmbService lifecycle, NBNS :137 / Browser :138 integration, and
// SmbPeerGateway virtual server routing (read-only YoreNet peers in Network
// Neighborhood).

import { describe, expect, jest, test } from "bun:test";
import type { FileEntry, WriteRecord } from "../../files.ts";
import { NTSTATUS } from "./types.ts";
import {
  buildNbstatRequest,
  encodeNetBiosName,
  NB_SUFFIX,
  NBNS_TYPE,
  parseNbstatResponse,
} from "./netbios.ts";
import { SmbStatusError, type ShareVfs } from "./shares.ts";
import { connectSmbClient, type SmbByteStream } from "./smb-client.ts";
import { createDirectSmbEngine } from "./worker-client.ts";
import { SmbPeerGateway } from "./peer-gateway.ts";
import { MOST_CONNECTIONS, MOST_FROM_ONE } from "./limits.ts";
import { UNTAKEN_LIMIT_MS } from "./outgoing-answers.ts";
import {
  SmbService,
  type SmbLanHooks,
  type SmbLanState,
  type SmbSharingState,
  type SmbStatus,
  type SmbTcpConn,
  type SmbUdpDatagram,
} from "./service.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

function makeMockVfs(): ShareVfs {
  const byPath = new Map<string, FileEntry & { _bytes?: Uint8Array }>();
  const byId = new Map<string, FileEntry & { _bytes?: Uint8Array }>();
  const seed = (id: string, path: string, type: "folder" | "file", body?: string) => {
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
    byPath.set(path, rec);
    byId.set(id, rec);
  };
  seed("root", "/Home/Shared", "folder");
  seed("f1", "/Home/Shared/Local.txt", "file", "local content");

  return {
    list: (p) =>
      Promise.resolve([...byPath.values()].filter((r) => r.parent === p && r.path !== p)),
    stat: (p) => Promise.resolve(byPath.get(p) ?? null),
    readBlob: (p) => {
      const r = byPath.get(p);
      if (!r) return Promise.reject(new Error("ENOENT"));
      return Promise.resolve(new Blob([r._bytes ? r._bytes.slice() : new Uint8Array(0)]));
    },
    write: (p, _r: WriteRecord) => Promise.resolve({ id: "new", name: p, path: p, type: "file" }),
    renameById: () => Promise.reject(new Error("unused")),
    removeById: () => Promise.resolve(),
    isWritablePath: () => true,
    beginSession: () => Promise.resolve({ id: "s1", end: () => Promise.resolve() }),
    pathFor: (id) => Promise.resolve(byId.get(id)?.path ?? null),
    statById: (id) => Promise.resolve(byId.get(id) ?? null),
    writeById: () => Promise.reject(new Error("unused")),
  };
}

function makeFakeLan(initial: SmbLanState) {
  let state = initial;
  const listeners = new Set<() => void>();
  const tcpHandlers = new Map<number, (conn: SmbTcpConn) => void>();
  const udpHandlers = new Map<number, (d: SmbUdpDatagram) => void | Promise<void>>();
  const reading: string[] = [];
  const broadcasts: Array<{ host: string; port: number; data: Uint8Array }> = [];

  const hooks: SmbLanHooks = {
    state: () => state,
    onChange: (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    listenTcp: (port, _label, onConn) => {
      tcpHandlers.set(port, onConn);
      return {
        unregister: () => {
          tcpHandlers.delete(port);
        },
      };
    },
    listenUdp: (port, _label, onDatagram) => {
      udpHandlers.set(port, onDatagram);
      return {
        send: (host, dstPort, data) => {
          broadcasts.push({ host, port: dstPort, data });
          return Promise.resolve();
        },
        unregister: () => {
          udpHandlers.delete(port);
        },
      };
    },
  };

  /** `takes` false is a visitor who takes nothing of what is sent. */
  const dialTcp = (port: number, takes = true, from?: string): SmbByteStream => {
    const handler = tcpHandlers.get(port);
    if (!handler) throw new Error(`port ${String(port)} not listening`);
    let srvOnData: ((b: Uint8Array) => void) | null = null;
    let srvOnClose: (() => void) | null = null;
    const client: SmbByteStream = {
      onData: null,
      onClose: null,
      send: (b) => {
        queueMicrotask(() => {
          srvOnData?.(b);
        });
      },
      close: () => {
        queueMicrotask(() => {
          srvOnClose?.();
          client.onClose?.(false);
        });
      },
    };
    const srvConn: SmbTcpConn = {
      from,
      onData: (cb) => {
        srvOnData = cb;
      },
      write: (b, taken) => {
        if (!takes) return;
        queueMicrotask(() => {
          client.onData?.(b);
          taken?.();
        });
      },
      onClose: (cb) => {
        srvOnClose = cb;
      },
      pause: () => void reading.push("paused"),
      resume: () => void reading.push("goes on"),
      close: () => {
        srvOnClose?.();
        queueMicrotask(() => {
          client.onClose?.(false);
        });
      },
    };
    handler(srvConn);
    return client;
  };

  return {
    hooks,
    tcpHandlers,
    udpHandlers,
    broadcasts,
    /** What was done with the connections because too much waited. */
    reading,
    dialTcp,
    setState(next: SmbLanState) {
      state = next;
      for (const fn of listeners) fn();
    },
  };
}

describe("SmbService & SmbPeerGateway", () => {
  test("reconciles LAN + sharing transitions, answers NBSTAT, and routes YoreNet peers read-only", async () => {
    const lan = makeFakeLan({
      enabled: true,
      guests: 0,
      ip: "10.0.2.1",
      broadcastIp: "10.0.2.255",
    });
    let sharingState: SmbSharingState = {
      on: true,
      folders: ["/Shared"],
      home: "/Home",
      name: "Yore-Box",
    };
    const shareListeners = new Set<() => void>();
    const statuses: SmbStatus[] = [];

    const service = new SmbService({
      lan: lan.hooks,
      sharing: {
        state: () => sharingState,
        onChange: (fn) => {
          shareListeners.add(fn);
          return () => {
            shareListeners.delete(fn);
          };
        },
      },
      vfs: makeMockVfs(),
      spawnEngine: (backend) => Promise.resolve(createDirectSmbEngine(backend)),
      setStatus: (s) => {
        statuses.push(s);
      },
      announceIntervalMs: 60_000,
    });

    const peerGw = new SmbPeerGateway({
      peers: {
        list: () => [{ pubkey: "peer-alice", hostname: "Alice" }],
        onChange: () => () => {},
        onShareListChange: () => () => {},
      },
      peerFs: {
        list: (_pk, path) => {
          if (path === "/") {
            return Promise.resolve([{ id: "d1", name: "Docs", path: "/Docs", type: "folder" }]);
          }
          if (path === "/Docs") {
            return Promise.resolve([
              { id: "p1", name: "Poem.txt", path: "/Docs/Poem.txt", type: "file", size: 11 },
            ]);
          }
          return Promise.resolve([]);
        },
        stat: () => Promise.resolve(null),
        read: () => Promise.resolve({ body: "hello alice" }),
      },
      selfPubkey: () => "self-pk",
      hostName: () => "Yore-Box",
      onUpdate: () => {
        service.refreshWorkerConfig();
      },
    });
    service.setPeerGateway(peerGw);

    service.start();
    await new Promise((r) => setTimeout(r, 20));
    expect(service.status.state).toBe("off"); // 0 guests attached

    // Attach 1 guest -> transitions to serving
    lan.setState({ enabled: true, guests: 1, ip: "10.0.2.1", broadcastIp: "10.0.2.255" });
    await new Promise((r) => setTimeout(r, 40));
    expect(service.status.state).toBe("serving");
    expect(service.status.serverName).toBe("YORE-BOX");
    expect(service.status.shares).toEqual(["Shared"]);
    expect(lan.tcpHandlers.has(445)).toBe(true);
    expect(lan.tcpHandlers.has(139)).toBe(true);
    expect(lan.broadcasts.length).toBeGreaterThan(0);

    // NBSTAT on UDP :137 includes both YORE-BOX and virtual peer ALICE
    const nbReplies: Uint8Array[] = [];
    await lan.udpHandlers.get(137)?.({
      host: "10.0.2.100",
      port: 137,
      data: buildNbstatRequest(0x2222),
      reply: (d) => {
        nbReplies.push(d);
        return Promise.resolve();
      },
    });
    expect(nbReplies).toHaveLength(1);
    const nb = parseNbstatResponse(nbReplies[0] ?? new Uint8Array(0));
    expect(
      nb?.entries.some((e) => e.name === "YORE-BOX" && e.suffix === NB_SUFFIX.FILE_SERVER),
    ).toBe(true);
    expect(nb?.entries.some((e) => e.name === "ALICE" && e.suffix === NB_SUFFIX.FILE_SERVER)).toBe(
      true,
    );

    // Connect as SMB2 client to virtual peer ALICE (via host="ALICE" UNC \\ALICE\Docs)
    const peerClient = await connectSmbClient({
      host: "ALICE",
      serverName: "ALICE",
      credentials: { kind: "guest" },
      connectTcp: (_h, port) => Promise.resolve(lan.dialTcp(port)),
    });
    const peerShares = await peerClient.listShares();
    expect(peerShares.some((s) => s.name === "Docs")).toBe(true);

    const docs = await peerClient.connectShare("Docs");
    const items = await docs.listDir("");
    expect(items.map((i) => i.name)).toEqual(["Poem.txt"]);
    expect(dec.decode(await docs.readAll("Poem.txt"))).toBe("hello alice");

    // Writes to YoreNet peer shares MUST be refused with MEDIA_WRITE_PROTECTED
    let writeStatus = 0;
    try {
      await docs.openWriter("Hack.txt", "new");
    } catch (err) {
      if (err instanceof SmbStatusError) writeStatus = err.status;
    }
    expect(writeStatus).toBe(NTSTATUS.MEDIA_WRITE_PROTECTED);

    await docs.disconnect();
    await peerClient.close();

    // A client that asks faster than it is answered has to wait.
    const flood = lan.dialTcp(445);
    // The smallest messages there are, as many as may wait and one more.
    flood.send(new Uint8Array(1024 * 1024 + 8));
    while (lan.reading.length < 2) await new Promise((r) => setTimeout(r));
    expect(lan.reading).toEqual(["paused", "goes on"]);
    flood.close();

    // Turning File Sharing off stops server cleanly
    sharingState = { ...sharingState, on: false };
    for (const fn of shareListeners) fn();
    await new Promise((r) => setTimeout(r, 30));
    expect(service.status.state).toBe("off");
    expect(lan.tcpHandlers.size).toBe(0);

    // Unused imports sanity
    expect(encodeNetBiosName("A", 0).length).toBe(34);
    expect(NBNS_TYPE.NB).toBe(0x0020);
    await service.dispose();
  });

  test("the connection quiet longest gives way to a new one, and none that is in use", async () => {
    const lan = makeFakeLan({ enabled: true, guests: 1, ip: "10.0.2.1", broadcastIp: null });
    let answering: readonly number[] = [];
    let time = 0;
    const closed: string[] = [];
    const service = new SmbService({
      lan: lan.hooks,
      sharing: {
        state: () => ({ on: true, folders: ["/Shared"], home: "/Home", name: "Yore-Box" }),
        onChange: () => () => {},
      },
      vfs: makeMockVfs(),
      spawnEngine: (backend) => {
        const engine = createDirectSmbEngine(backend);
        return Promise.resolve({
          ...engine,
          answering: () => Promise.resolve(new Set(answering.map((n) => `smb-${String(n)}`))),
          closeConn: (id, abort) => {
            closed.push(id);
            engine.closeConn(id, abort);
          },
        });
      },
      setStatus: () => {},
      clock: () => ++time,
    });
    service.start();
    while (service.status.state !== "serving") await new Promise((r) => setTimeout(r));
    const count = () => service.status.clients.length;
    const settled = () => new Promise((r) => setTimeout(r));
    /** Dials, and answers whom the server hung up on: by number, as they came. */
    let dialled = 0;
    const dial = async (from?: string) => {
      closed.length = 0;
      const stream = lan.dialTcp(445, true, from);
      dialled++;
      await settled();
      return { stream, gone: closed.map((id) => Number(id.slice("smb-".length))) };
    };
    const [one, other] = ["10.0.2.15", "10.0.2.16"];
    const first = await dial(one);
    for (let i = 1; i < MOST_FROM_ONE; i++) expect((await dial(one)).gone).toEqual([]);
    // The first has said something since: the second is the one quiet longest.
    first.stream.send(new Uint8Array(1));
    await settled();
    expect((await dial(one)).gone).toEqual([2]);
    // The next one is being answered.
    answering = [3];
    expect((await dial(one)).gone).toEqual([4]);
    expect((await dial(other)).gone).toEqual([]);
    expect(count()).toBe(MOST_FROM_ONE + 1);
    // All of its own are in use: then the new one has to go.
    answering = Array.from({ length: dialled }, (_, i) => i + 1);
    expect((await dial(one)).gone).toEqual([dialled]);
    // Full: the machine with the most gives way, whoever comes.
    answering = [];
    while (count() < MOST_CONNECTIONS)
      expect((await dial(`10.0.2.${String(20 + count())}`)).gone).toEqual([]);
    expect((await dial("10.0.2.200")).gone).toEqual([3]);
    expect(count()).toBe(MOST_CONNECTIONS);
    // An engine that takes its time lets in no more than as many again.
    for (let i = 0; i < 2 * MOST_CONNECTIONS; i++) lan.dialTcp(445, true, `10.0.3.${String(i)}`);
    expect(count()).toBe(2 * MOST_CONNECTIONS);
    await settled();
    expect(count()).toBe(MOST_CONNECTIONS);
    await service.dispose();
  });

  test("an announcement that is ready after the server stopped is not sent", async () => {
    const lan = makeFakeLan({ enabled: true, guests: 1, ip: "10.0.2.1", broadcastIp: null });
    const asked = Promise.withResolvers<undefined>();
    const ready = Promise.withResolvers<readonly Uint8Array[]>();
    const service = new SmbService({
      lan: lan.hooks,
      sharing: {
        state: () => ({ on: true, folders: ["/Shared"], home: "/Home", name: "Yore-Box" }),
        onChange: () => () => {},
      },
      vfs: makeMockVfs(),
      spawnEngine: (backend) =>
        Promise.resolve({
          ...createDirectSmbEngine(backend),
          buildAnnouncements: () => {
            asked.resolve(undefined);
            return ready.promise;
          },
        }),
      setStatus: () => {},
      announceIntervalMs: 60_000,
    });
    service.start();
    await asked.promise;
    await service.dispose();
    // An error here has no caller to go to: it would fail the run.
    ready.resolve([new Uint8Array([1]), new Uint8Array([2])]);
    await new Promise((r) => setTimeout(r, 20));
    expect(lan.broadcasts).toEqual([]);
  });
});

/** Lets all that is under way come to rest, with the clock standing still. */
function rest(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

test("a visitor who is gone while reading is paused is let go", async () => {
  const lan = makeFakeLan({
    enabled: true,
    guests: 1,
    ip: "10.0.2.1",
    broadcastIp: "10.0.2.255",
  });
  const ended: { connId: string; abortWrites: boolean }[] = [];
  const service = new SmbService({
    lan: lan.hooks,
    sharing: {
      state: () => ({ on: true, folders: ["/Shared"], home: "/Home", name: "Yore-Box" }),
      onChange: () => () => {},
    },
    vfs: makeMockVfs(),
    spawnEngine: (backend) => {
      const engine = createDirectSmbEngine(backend);
      return Promise.resolve({
        ...engine,
        closeConn(connId, abortWrites) {
          ended.push({ connId, abortWrites });
          engine.closeConn(connId, abortWrites);
        },
      });
    },
    setStatus: () => {},
    announceIntervalMs: 60_000,
  });
  service.start();
  while (service.status.state !== "serving") await new Promise((r) => setTimeout(r));

  jest.useFakeTimers();
  try {
    const gone = lan.dialTcp(139, false);
    // Each asks for a name that is none, and is told so in five bytes: far more
    // of them than are answered while nobody takes the answers.
    const asks = new Uint8Array(4 * 1024 * 1024);
    for (let i = 0; i < asks.length; i += 4) asks[i] = 0x81;
    gone.send(asks);
    await rest();
    expect(lan.reading).toEqual(["paused"]);

    jest.advanceTimersByTime(UNTAKEN_LIMIT_MS - 1);
    expect(service.status.clients).toHaveLength(1);
    expect(ended).toEqual([]);

    const [client] = service.status.clients;
    jest.advanceTimersByTime(1);
    expect(service.status.clients).toEqual([]);
    expect(ended).toEqual([{ connId: client?.id ?? "", abortWrites: true }]);
  } finally {
    jest.useRealTimers();
  }
  await service.dispose();
});
