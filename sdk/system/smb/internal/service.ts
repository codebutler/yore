// The SMB service's run state: manages the SMB file server (TCP :445 Direct TCP,
// TCP :139 NetBIOS Session Service, UDP :137 NBNS/NBSTAT, UDP :138 NetBIOS
// Datagram / CIFS Browser), the SMB client role (SmbNeighbors in Filer ▸
// Neighbors), and the YoreNet Peer Gateway (exposing online YoreNet peers as
// read-only SMB servers on the virtual LAN).
//
// Everything external (LAN sockets, sharing settings, VFS, worker engine, peer
// gateway) is injected so the state machine is tested headless in service.test.ts.

import type { HeldNotice } from "../../neighbors/internal/held-writes.ts";
import type { MayServe } from "../../sharing/internal/where-it-leads.ts";
import { MOST_CONNECTIONS, MOST_FROM_ONE, QUIET_MS } from "./limits.ts";
import { toNetBiosName } from "./netbios.ts";
import { STYPE, type RpcServerInfo, type RpcShareInfo } from "./rpc.ts";
import { ShareHost, shareSpecs, type ShareVfs } from "./shares.ts";
import type { SmbServerBackend } from "./smb2.ts";
import type { BrowserAnnouncementEvent } from "./server-dispatch.ts";
import type { SmbEngineClient } from "./worker-client.ts";
import type { SmbPeerGateway } from "./peer-gateway.ts";
import { OutgoingAnswers } from "./outgoing-answers.ts";
import { dbg } from "./debug.ts";

export type SmbState = "off" | "starting" | "serving" | "error" | "unavailable";

export interface SmbClientInfo {
  readonly id: string;
  readonly port: 445 | 139;
  readonly since: number;
}

export interface SmbStatus {
  readonly state: SmbState;
  /** The NetBIOS / computer name guests see while starting or serving. */
  readonly serverName: string | null;
  /** The gateway IPv4 address guests connect to (e.g. "10.0.2.1"), while serving. */
  readonly address: string | null;
  /** The shared folder names advertised over SMB, while serving. */
  readonly shares: readonly string[];
  /** Why it is off, failed, or unavailable. */
  readonly reason: string | null;
  /** Active SMB TCP connections, oldest first, while serving. */
  readonly clients: readonly SmbClientInfo[];
}

export const SMB_OFF: SmbStatus = {
  state: "off",
  serverName: null,
  address: null,
  shares: [],
  reason: null,
  clients: [],
};

export interface SmbLanState {
  readonly enabled: boolean;
  readonly guests: number;
  readonly ip: string | null;
  readonly broadcastIp: string | null;
}

export interface SmbSharingState {
  readonly on: boolean;
  readonly folders: readonly string[];
  readonly home: string;
  readonly name: string;
}

export interface SmbTcpConn {
  /** The address it comes from, where that is known. */
  readonly from?: string | undefined;
  onData(cb: (bytes: Uint8Array) => void): void;
  /** `taken` hears when all of it has gone out. */
  write(bytes: Uint8Array, taken?: () => void): void;
  onClose(cb: () => void): void;
  /** Reads nothing more, so that the other side has to wait. */
  pause(): void;
  resume(): void;
  close(): void;
}

export interface SmbUdpDatagram {
  readonly host: string;
  readonly port: number;
  readonly data: Uint8Array;
  reply(data: Uint8Array): Promise<void>;
}

export interface SmbUdpHandle {
  send(host: string, port: number, data: Uint8Array): Promise<void>;
  unregister(): void;
}

export interface SmbLanHooks {
  state(): SmbLanState;
  onChange(fn: () => void): () => void;
  listenTcp(
    port: number,
    label: string,
    onConn: (conn: SmbTcpConn) => void,
  ): { unregister(): void };
  listenUdp(
    port: number,
    label: string,
    onDatagram: (d: SmbUdpDatagram) => void | Promise<void>,
  ): SmbUdpHandle;
}

export interface SmbServiceDeps {
  readonly lan: SmbLanHooks | null;
  readonly sharing: {
    state(): SmbSharingState;
    onChange(fn: () => void): () => void;
  };
  readonly vfs: ShareVfs;
  /** See ShareHostOptions. */
  readonly mayServe?: MayServe;
  readonly spawnEngine: (
    backend: SmbServerBackend,
    onCrash: (reason: string) => void,
  ) => Promise<SmbEngineClient>;
  readonly setStatus: (status: SmbStatus) => void;
  /** Tells the user about a file of a guest's. */
  readonly tell?: (notice: HeldNotice) => void;
  readonly onBrowserAnnouncement?: (ev: BrowserAnnouncementEvent) => void;
  readonly announceIntervalMs?: number;
  /** Milliseconds that only go on (tests give their own). */
  readonly clock?: () => number;
}

const DEFAULT_ANNOUNCE_MS = 45_000;

interface Connection {
  readonly info: SmbClientInfo;
  readonly from: string | undefined;
  /** When it last said something. */
  heard: number;
  /** Whether an answer is still going out to it. */
  readonly isTaking: () => boolean;
  /** Lets what is left go out, and closes it. */
  readonly close: () => void;
  /** Closes it, and is done with it now: a machine that is gone never says that
   *  it closed its end. */
  readonly drop: () => void;
}

export class SmbService {
  readonly #deps: SmbServiceDeps;
  readonly #serverGuid: Uint8Array<ArrayBuffer>;

  #status: SmbStatus = SMB_OFF;
  #shareHost: ShareHost | null = null;
  #engine: SmbEngineClient | null = null;
  #peerGateway: SmbPeerGateway | null = null;
  #tcp445: { unregister(): void } | null = null;
  #tcp139: { unregister(): void } | null = null;
  #udp137: SmbUdpHandle | null = null;
  #udp138: SmbUdpHandle | null = null;
  #announceTimer: ReturnType<typeof setInterval> | null = null;

  #nextConnNum = 1;
  readonly #activeConns = new Map<string, Connection>();
  /** The engine that is being asked whom to hang up on. */
  #thinning: SmbEngineClient | null = null;
  #runningKey: string | null = null;
  #queue: Promise<void> = Promise.resolve();
  #unsubLan: (() => void) | null = null;
  #unsubSharing: (() => void) | null = null;
  #disposed = false;

  constructor(deps: SmbServiceDeps) {
    this.#deps = deps;
    this.#serverGuid = new Uint8Array(16);
    crypto.getRandomValues(this.#serverGuid);
  }

  get status(): SmbStatus {
    return this.#status;
  }

  /** Stores what the guests have written so far; resolves when that is done. */
  async stored(): Promise<void> {
    await this.#shareHost?.stored();
  }

  /** Number of files being written by SMB guests now (for confirmSmbWritesStop). */
  get filesBeingWritten(): number {
    return this.#shareHost?.filesBeingWritten ?? 0;
  }

  /** Own server name + all active YoreNet peer virtual names (excluded from SmbNeighbors). */
  ownNames(): ReadonlySet<string> {
    const out = new Set<string>();
    if (this.#status.serverName) out.add(this.#status.serverName.toUpperCase());
    if (this.#peerGateway) {
      for (const n of this.#peerGateway.ownNames()) out.add(n.toUpperCase());
    }
    return out;
  }

  setPeerGateway(gateway: SmbPeerGateway): void {
    this.#peerGateway = gateway;
  }

  /** Start watching LAN + sharing settings and reconcile immediately. */
  start(): void {
    if (!this.#deps.lan) {
      this.#setStatus({
        ...SMB_OFF,
        state: "unavailable",
        reason: "Virtual network is not available.",
      });
      return;
    }
    this.#unsubLan = this.#deps.lan.onChange(() => {
      this.#scheduleReconcile();
    });
    this.#unsubSharing = this.#deps.sharing.onChange(() => {
      this.#scheduleReconcile();
    });
    this.#scheduleReconcile();
  }

  /** Push updated virtual peer-server names/browse list into the running engine. */
  refreshWorkerConfig(): void {
    if (!this.#engine || !this.#shareHost || !this.#deps.lan) return;
    const lan = this.#deps.lan.state();
    const sharing = this.#deps.sharing.state();
    const serverName = toNetBiosName(sharing.name, "YORE");
    const ip = lan.ip ?? "10.0.2.1";
    const virtuals = this.#peerGateway?.virtualServers() ?? [];
    const browserServers: RpcServerInfo[] = [
      {
        name: serverName,
        majorVersion: 5,
        minorVersion: 1,
        serverType: 0x00001003,
        comment: `${sharing.name} (Yore)`,
      },
      ...(this.#peerGateway?.browserServerInfos() ?? []),
    ];
    this.#engine.configure({
      serverName,
      workgroup: "WORKGROUP",
      ip,
      comment: `${sharing.name} (Yore)`,
      serverGuid: this.#serverGuid,
      virtualServers: virtuals,
      browserServers,
    });
    void this.#broadcastAnnouncements();
  }

  /** Ordered shutdown: stop listeners, abort unfinished writes cleanly, shut down worker. */
  async dispose(): Promise<void> {
    this.#disposed = true;
    this.#unsubLan?.();
    this.#unsubLan = null;
    this.#unsubSharing?.();
    this.#unsubSharing = null;
    await this.#enqueue(() => this.#stopServer("Stopped."));
  }

  #setStatus(next: SmbStatus): void {
    this.#status = next;
    this.#deps.setStatus(next);
  }

  #emitClients(): void {
    if (this.#status.state !== "serving") return;
    this.#setStatus({
      ...this.#status,
      clients: [...this.#activeConns.values()].map((c) => c.info),
    });
  }

  #scheduleReconcile(): void {
    void this.#enqueue(() => this.#reconcile());
  }

  #enqueue(fn: () => Promise<void>): Promise<void> {
    const task = this.#queue.then(fn, fn);
    this.#queue = task.then(
      () => {},
      () => {},
    );
    return task;
  }

  async #reconcile(): Promise<void> {
    if (this.#disposed || !this.#deps.lan) return;
    const lan = this.#deps.lan.state();
    const sharing = this.#deps.sharing.state();

    if (!lan.enabled) {
      await this.#stopServer("Virtual network is off.");
      return;
    }
    if (lan.guests === 0) {
      await this.#stopServer("No virtual machine attached.");
      return;
    }
    if (!sharing.on) {
      await this.#stopServer("File Sharing is off.");
      return;
    }
    if (sharing.folders.length === 0) {
      await this.#stopServer("No folders are shared.");
      return;
    }
    const cleanName = sharing.name.trim();
    if (!cleanName) {
      await this.#stopServer("Computer has no name.");
      return;
    }

    const serverName = toNetBiosName(cleanName, "YORE");
    const ip = lan.ip ?? "10.0.2.1";
    const key = JSON.stringify({
      serverName,
      ip,
      home: sharing.home,
      folders: [...sharing.folders],
    });
    if (this.#runningKey === key && this.#engine) {
      return;
    }

    // Restart cleanly if config changed while serving.
    if (this.#engine) {
      await this.#stopServer(null);
    }

    const specs = shareSpecs(
      sharing.folders,
      (p) => this.#deps.vfs.isWritablePath(p),
      sharing.home,
    );
    if (specs.length === 0) {
      await this.#stopServer("No folders are shared.");
      return;
    }

    this.#setStatus({
      state: "starting",
      serverName,
      address: ip,
      shares: specs.map((s) => s.name),
      reason: null,
      clients: [],
    });

    try {
      const shareHost = new ShareHost({
        vfs: this.#deps.vfs,
        shares: specs,
        mayServe: this.#deps.mayServe,
        isShared: (path) => {
          const cur = this.#deps.sharing.state();
          if (!cur.on) return false;
          const home = cur.home.replace(/\/+$/, "");
          return cur.folders.some((f) => `${home}/${f.replace(/^\/+/, "")}` === path);
        },
        log: (m) => {
          dbg(m);
        },
        warn: (m) => {
          console.warn("[smb]", m);
        },
        tell: this.#deps.tell,
        makeRoom: () => this.#closeUnusedFiles(shareHost),
      });
      this.#shareHost = shareHost;

      const backend = this.#buildBackend(shareHost, serverName, `${cleanName} (Yore)`);
      const engine = await this.#deps.spawnEngine(backend, (reason) => {
        console.warn("[smb] protocol worker crashed:", reason);
        void this.#enqueue(async () => {
          await this.#stopServer(reason);
          this.#setStatus({ ...SMB_OFF, state: "error", reason });
        });
      });
      this.#engine = engine;
      this.#peerGateway?.start();

      const virtuals = this.#peerGateway?.virtualServers() ?? [];
      const browserServers: RpcServerInfo[] = [
        {
          name: serverName,
          majorVersion: 5,
          minorVersion: 1,
          serverType: 0x00001003,
          comment: `${cleanName} (Yore)`,
        },
        ...(this.#peerGateway?.browserServerInfos() ?? []),
      ];
      engine.configure({
        serverName,
        workgroup: "WORKGROUP",
        ip,
        comment: `${cleanName} (Yore)`,
        serverGuid: this.#serverGuid,
        virtualServers: virtuals,
        browserServers,
      });

      this.#tcp445 = this.#deps.lan.listenTcp(445, "SMB", (conn) => {
        this.#acceptConn(conn, 445);
      });
      this.#tcp139 = this.#deps.lan.listenTcp(139, "NetBIOS-SSN", (conn) => {
        this.#acceptConn(conn, 139);
      });
      this.#udp137 = this.#deps.lan.listenUdp(137, "NBNS", async (d) => {
        const reply = await this.#engine?.handleNbns(d.data);
        if (reply) await d.reply(reply).catch(() => {});
      });
      this.#udp138 = this.#deps.lan.listenUdp(138, "NetBIOS-DGM", async (d) => {
        const res = await this.#engine?.handleBrowser(d.data);
        if (!res) return;
        if (res.announcement) this.#deps.onBrowserAnnouncement?.(res.announcement);
        for (const r of res.replies) {
          await this.#udp138?.send(r.host, r.port, r.data).catch(() => {});
        }
      });

      this.#runningKey = key;
      this.#setStatus({
        state: "serving",
        serverName,
        address: ip,
        shares: specs.map((s) => s.name),
        reason: null,
        clients: [],
      });
      dbg(`serving \\\\${serverName} (${ip}) shares=[${specs.map((s) => s.name).join(", ")}]`);

      // Send initial CIFS Browser announcement and schedule periodic re-announcements.
      void this.#broadcastAnnouncements();
      const intervalMs = this.#deps.announceIntervalMs ?? DEFAULT_ANNOUNCE_MS;
      this.#announceTimer = setInterval(() => {
        void this.#broadcastAnnouncements();
      }, intervalMs);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      await this.#stopServer(null);
      this.#setStatus({ ...SMB_OFF, state: "error", reason });
    }
  }

  async #broadcastAnnouncements(): Promise<void> {
    const udp = this.#udp138;
    if (!this.#engine || !udp || !this.#deps.lan) return;
    const lan = this.#deps.lan.state();
    if (!lan.enabled) return;
    const bcast = lan.broadcastIp ?? "10.0.2.255";
    const datagrams = await this.#engine.buildAnnouncements().catch(() => []);
    for (const d of datagrams) {
      // The server may have stopped, or started anew, in the meantime.
      if (this.#udp138 !== udp) return;
      await udp.send(bcast, 138, d).catch(() => {});
    }
  }

  #now(): number {
    return (this.#deps.clock ?? (() => performance.now()))();
  }

  /** The connections nobody would miss, the one quiet longest first: none that
   *  is asking, being answered or writing a file. Null when the server stopped
   *  meanwhile. */
  async #unused(): Promise<Connection[] | null> {
    const engine = this.#engine;
    if (!engine) return null;
    const asked = this.#now();
    const answering = await engine.answering();
    if (this.#engine !== engine) return null;
    return [...this.#activeConns.values()]
      .filter(
        ({ info: { id }, heard, isTaking }) =>
          // (What it said since is not in the answer.)
          heard < asked &&
          !answering.has(id) &&
          !isTaking() &&
          !this.#shareHost?.useOf(id).isWriting,
      )
      .sort((a, b) => a.heard - b.heard);
  }

  /** Those of whom there is one too many, the newest last, and among them those
   *  whose machines have the most: one of these is to go. */
  #tooMany(): { readonly all: Connection[]; readonly most: Connection[] } | null {
    const all = [...this.#activeConns.values()];
    const sizes = new Map<string | undefined, number>();
    for (const { from } of all) sizes.set(from, (sizes.get(from) ?? 0) + 1);
    const largest = Math.max(0, ...sizes.values());
    const most = all.filter(({ from }) => sizes.get(from) === largest);
    if (largest > MOST_FROM_ONE) {
      const same = most.filter(({ from }) => from === most[0]?.from);
      return { all: same, most: same };
    }
    return all.length > MOST_CONNECTIONS ? { all, most } : null;
  }

  /** Each connection may hold open files and unread messages: a machine gets no
   *  more of them than on Linux (shell/platforms/linux-share/daemon.ts). A
   *  machine that is switched off or put back to an earlier state never ends the
   *  ones it had, so the one quiet longest gives way to a new one. */
  async #thinOut(): Promise<void> {
    const engine = this.#engine;
    if (!engine || this.#thinning === engine) return;
    this.#thinning = engine;
    try {
      while (this.#tooMany()) {
        const unused = await this.#unused();
        if (!unused) return;
        for (let many = this.#tooMany(); many; many = this.#tooMany()) {
          const { all, most } = many;
          // All of them in use: then the new one has to go.
          const one =
            unused.find((each) => this.#activeConns.has(each.info.id) && most.includes(each)) ??
            all.at(-1);
          if (!one) return;
          dbg(`hung up on ${one.from ?? "a machine"}: ${String(this.#activeConns.size)} in all`);
          one.drop();
        }
      }
    } finally {
      if (this.#thinning === engine) this.#thinning = null;
    }
  }

  /** Only so many files are open at once, and a machine that is gone never
   *  closes its own: hangs up on the one quiet longest that has some. */
  async #closeUnusedFiles(host: ShareHost): Promise<void> {
    const before = this.#now() - QUIET_MS;
    const one = (await this.#unused())?.find(
      ({ info, heard }) => heard < before && host.useOf(info.id).isOpen,
    );
    if (!one) return;
    dbg(`hung up on ${one.from ?? "a machine"}, whose open files are in the way`);
    one.drop();
    await host.closeConnection(one.info.id);
  }

  #acceptConn(conn: SmbTcpConn, port: 445 | 139): void {
    const engine = this.#engine;
    // (Beyond the limits only while the engine is asked who may go.)
    if (!engine || this.#activeConns.size >= 2 * MOST_CONNECTIONS) {
      conn.close();
      return;
    }
    const connId = `smb-${String(this.#nextConnNum++)}`;
    const info: SmbClientInfo = { id: connId, port, since: Date.now() };
    const answers = new OutgoingAnswers({
      write: (piece, taken) => {
        conn.write(piece, taken);
      },
      onGivenUp: () => {
        conn.close();
      },
    });
    const close = () => {
      answers.finish();
      conn.close();
    };
    const over = () => {
      answers.end();
      if (!this.#activeConns.delete(connId)) return;
      engine.closeConn(connId, true);
      this.#emitClients();
    };
    const connection: Connection = {
      info,
      from: conn.from,
      heard: this.#now(),
      isTaking: () => answers.isWaiting,
      close,
      drop: () => {
        close();
        over();
      },
    };
    this.#activeConns.set(connId, connection);
    this.#emitClients();

    engine.openConn(connId, port === 445, {
      send: (bytes, taken) => {
        answers.send(bytes, taken);
      },
      onFull: (isFull) => {
        if (isFull) conn.pause();
        else conn.resume();
      },
      onFatal: close,
    });
    conn.onData((bytes) => {
      connection.heard = this.#now();
      engine.pushConnData(connId, bytes);
    });
    conn.onClose(over);
    void this.#thinOut();
  }

  #buildBackend(shareHost: ShareHost, serverName: string, comment: string): SmbServerBackend {
    const peerGw = () => this.#peerGateway;
    const isPeerServer = (srv: string | null) => Boolean(srv && peerGw()?.hasServer(srv));

    return {
      serverName,
      workgroup: "WORKGROUP",
      serverGuid: this.#serverGuid,
      comment,

      listShares: async (srv): Promise<readonly RpcShareInfo[]> => {
        if (srv && isPeerServer(srv)) {
          return (await peerGw()?.listShares(srv)) ?? [];
        }
        return [
          ...shareHost.shares.map((s) => ({
            name: s.name,
            type: STYPE.DISKTREE,
            remark: s.remark,
          })),
          { name: "IPC$", type: STYPE.IPC_SPECIAL, remark: "IPC Service" },
        ];
      },

      findShare: async (srv, shareName) => {
        if (srv && isPeerServer(srv)) {
          return (await peerGw()?.findShare(srv, shareName)) ?? null;
        }
        return shareHost.findShare(shareName);
      },

      open: async (p) => {
        if (p.serverName && isPeerServer(p.serverName)) {
          const gw = peerGw();
          if (!gw) throw new Error("peer gateway unavailable");
          return await gw.open({ ...p, serverName: p.serverName });
        }
        return await shareHost.open(p);
      },

      read: (h, off, len) => {
        const gw = peerGw();
        if (gw?.ownsHandle(h)) return gw.read(h, off, len);
        return shareHost.read(h, off, len);
      },

      write: (h, off, data) => shareHost.write(h, off, data),
      setEndOfFile: (h, sz) => shareHost.setEndOfFile(h, sz),
      setMtime: (h, ms) => shareHost.setBasicInfo(h, ms),
      setDeleteOnClose: (h, f) => shareHost.setDeleteOnClose(h, f),
      rename: (h, to, rep) => shareHost.rename(h, to, rep),

      statHandle: (h) => {
        const gw = peerGw();
        if (gw?.ownsHandle(h)) return gw.statHandle(h);
        return shareHost.statHandle(h);
      },

      queryDirectory: (h, pat, opts) => {
        const gw = peerGw();
        if (gw?.ownsHandle(h)) return gw.queryDirectory(h, pat, opts);
        return shareHost.queryDirectory(h, pat, opts);
      },

      fsSpace: (_srv, name) => {
        if (shareHost.findShare(name)) return shareHost.fsSpace(name);
        return Promise.resolve({
          totalBytes: 1024 * 1024 * 1024,
          freeBytes: 0,
        });
      },

      flush: async (h) => {
        if (!peerGw()?.ownsHandle(h)) await shareHost.flush(h);
      },

      closeHandle: (h, abort = false) => {
        const gw = peerGw();
        if (gw?.ownsHandle(h)) return gw.closeHandle(h);
        return shareHost.closeHandle(h, abort);
      },

      closeSession: async (ownerSession) => {
        peerGw()?.closeSession(ownerSession);
        await shareHost.closeSessionHandles(ownerSession);
      },
    };
  }

  async #stopServer(reason: string | null): Promise<void> {
    if (this.#announceTimer !== null) {
      clearInterval(this.#announceTimer);
      this.#announceTimer = null;
    }
    this.#runningKey = null;

    this.#tcp445?.unregister();
    this.#tcp445 = null;
    this.#tcp139?.unregister();
    this.#tcp139 = null;
    this.#udp137?.unregister();
    this.#udp137 = null;
    this.#udp138?.unregister();
    this.#udp138 = null;

    for (const { close } of this.#activeConns.values()) {
      close();
    }
    this.#activeConns.clear();

    this.#peerGateway?.stop();

    const engine = this.#engine;
    this.#engine = null;
    if (engine) {
      await engine.shutdown().catch(() => {});
    }

    // It is there until it has stored everything: `stored` waits for that.
    const host = this.#shareHost;
    if (host) {
      await host.close().catch(() => {});
      this.#shareHost = null;
    }

    if (reason !== null) {
      this.#setStatus({ ...SMB_OFF, reason });
    }
  }
}
