// The AppleTalk service's run state: one STATION (the AfterTalk module in its
// worker, one port on the Yore LAN) and the roles it plays — the AppleShare
// SERVER (Yore in a Mac's Chooser) and the CLIENT (a Mac in Filer ▸
// Neighbors: discovery and AFP sessions, ./neighbors-source.ts). Everything
// it touches is injected (the LAN, sharing, the VFS, the worker), so its
// state machine is tested headless with doubles; sdk/system/appletalk.ts
// wires the real ones.
//
// THE STATION runs while the virtual network is on and at least one guest is
// attached to it (a desktop that never runs a VM never loads the engine),
// and for STATION_LINGER_MS after the last guest leaves (a VM restarting
// does not cost a reload of the engine). It stops — the client role closing
// its sessions first, the server ordered as below — when the network goes
// off, after the linger, on dispose, or when its worker dies (then retried).
//
// THE SERVER runs on the station exactly while all of these hold:
//   - the station runs;
//   - File Sharing is on, with at least one shared folder;
//   - the computer has a name.
// A change of name or folders restarts it, so the Chooser shows the new
// ones; the station stays up through it, so a Mac mounted in Neighbors is
// not dropped because a Yore folder was shared.
//
// One step at a time, never two at once: every change reconciles through one
// queue.

import type { StationClient, StationHandlers } from "./client.ts";
import { dbg, debugOn, engineLogLevel } from "./debug.ts";
import type { DesktopDb } from "./desktop-db.ts";
import { toMacName } from "./names.ts";
import type { PeerStationHost } from "./peer-gateway.ts";
import {
  decodeRecord,
  OP,
  readServerSession,
  RecordReader,
  RecordWriter,
  type ServerSession,
} from "./records.ts";
import { VolumeHost, volumeSpecs, type VolumeSpec, type VolumeVfs } from "./volumes.ts";

/** What the service is doing. */
export type AppleTalkState = "off" | "starting" | "serving" | "error" | "unavailable";

/** The service's state as Settings shows it. */
export interface AppleTalkStatus {
  readonly state: AppleTalkState;
  /** The name Macs see in the Chooser (while starting or serving). */
  readonly serverName: string | null;
  /** The server's AppleTalk address, "network.node", while serving. */
  readonly address: string | null;
  /** The volumes' Mac names, while serving. */
  readonly volumes: readonly string[];
  /** Why it is off, failed or unavailable. */
  readonly reason: string | null;
  /** The Macs connected now (AFP sessions), oldest first, while serving. */
  readonly macs: readonly AppleTalkMac[];
}

/** One Mac connected to the file server: an AFP session. */
export interface AppleTalkMac {
  /** The server's session id (never reused while it runs). */
  readonly session: number;
  /** The Mac's AppleTalk address, "network.node". A Mac sends no name. */
  readonly address: string;
  /** When it connected, Unix ms. */
  readonly since: number;
}

export const OFF: AppleTalkStatus = {
  state: "off",
  serverName: null,
  address: null,
  volumes: [],
  reason: null,
  macs: [],
};

/** The station's MAC: locally administered, unicast, "yore" in the middle.
 *  Not the gateway's or any vnet tap's (sdk/system/vnet.ts addHostPort). */
export const STATION_MAC = "02:79:6f:72:65:01";
const STATION_MAC_BYTES = STATION_MAC.split(":").map((h) => Number.parseInt(h, 16));

export interface LanState {
  readonly enabled: boolean;
  /** Guest ports attached to the bridge. */
  readonly guests: number;
  /** The attached guest ports' ids ("a LAN port changed" is a change of
   *  this list; nothing here knows what runs behind a port). */
  readonly ports?: readonly string[];
}

export interface SharingState {
  readonly on: boolean;
  /** Shared folders relative to `home`, as sharing stores them. */
  readonly folders: readonly string[];
  /** The home folder the shared folders are relative to. */
  readonly home: string;
  readonly name: string;
}

/** A station's requests, for the client role. */
export interface StationAccess {
  request(op: number, payload?: Uint8Array): Promise<{ status: number; payload: Uint8Array }>;
  /** This station's own server, "net.node", while it serves (discovery
   *  leaves its own registration out); null otherwise. */
  serverAddress(): string | null;
  /** Additional local server addresses owned by this desktop (e.g. YoreNet
   *  peer-proxy stations in Chooser) so discovery never lists them as Macs. */
  isOwnAddress?(address: string): boolean;
}

/** Secondary role: exposes YoreNet peers as AFP servers in Chooser. */
export interface PeerGatewayRole {
  up(host: PeerStationHost): void;
  stopping(lanUp: boolean): Promise<void>;
  down(): void;
  ownAddresses(): ReadonlySet<string>;
}

/** What a client session's server said (the clientAttention event). */
export interface ClientAttention {
  readonly code: number;
  /** The code's low 12 bits: minutes until shutdown; 0xFFF cancels one. */
  readonly minutes: number;
  /** bit 0 shutdown, bit 1 crash, bit 2 a server message, bit 3 disconnect. */
  readonly flags: number;
}

/** The client half: discovery and AFP sessions (./neighbors-source.ts). */
export interface ClientRole {
  /** The station is up: client ops may be sent. */
  up(station: StationAccess): void;
  /** The station is about to stop: close the sessions (bounded) and drop
   *  what is mounted. `lanUp` false: nothing would reach the Macs. */
  stopping(lanUp: boolean): Promise<void>;
  /** The station is gone (stopped, or its worker died). */
  down(reason: string): void;
  sessionLost(handle: number, reason: number): void;
  attention(handle: number, attention: ClientAttention): void;
  /** The LAN changed: the network went on or off, or a port came or went. */
  lanChanged(lan: LanState): void;
}

export interface ServiceDeps {
  /** The LAN, or null when this host has none (native): "unavailable". */
  lan: {
    state(): LanState;
    onChange(fn: () => void): () => void;
    attach(
      stream: { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> },
      mac: string,
    ): { detach(): void } | Promise<{ detach(): void }>;
  } | null;
  sharing: {
    state(): SharingState;
    onChange(fn: () => void): () => void;
  };
  vfs: VolumeVfs;
  /** Persistent Desktop database (FPOpenDT / dt* calls 0x50–0x57). */
  desktopDb?: DesktopDb;
  /** A station worker client; throws when this host binds no workers. */
  spawn(handlers: StationHandlers): StationClient;
  setStatus(status: AppleTalkStatus): void;
  /** A notice for the user that needs no answer: that Macs are being
   *  disconnected, or, with a title of its own, about one of the files. */
  notify?(text: string, title?: string): void;
  /** Tests only: a shorter STOP_GRACE_S. */
  stopGraceS?: number;
  /** Tests only: a shorter STATION_LINGER_MS. */
  stationLingerMs?: number;
  timers?: {
    setTimeout(fn: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
}

/**
 * Whether an engine log line is shown with debugging off (with it on,
 * every line is in the `[appletalk]` trace anyway). Warnings and errors
 * are (levels 3 and 4: 0 trace … 4 error), except kinds that are the
 * protocol working:
 * - a failed volume call ("OpenFork failed: AFPVolumeError(resultCode:
 *   -5018 …)"). That is the engine repeating the host's own reply; the
 *   volume host shows the real faults among them itself (VolumeHost's
 *   `warn`), and a "no .Timbuktu Host" or a drop-box refusal is not one;
 * - an AFP command the server does not offer ("Unsupported AFP command:
 *   0x30"), which a Mac asks for and copes without;
 * - an ATP retry ("ATP timeout after 1.0s (attempt 1/4)"): a client
 *   request to a slow Mac; the request's own failure is what matters, and
 *   the Neighbors source reports that.
 * Worker death and start/stop failures are reported by the service itself.
 */
export function engineLogShown(level: number, text: string): boolean {
  if (level < 3) return false;
  if (/\bAFPVolumeError\(resultCode: -?\d+/.test(text)) return false;
  if (/\bUnsupported AFP command\b/.test(text)) return false;
  if (/\bATP timeout after\b/.test(text)) return false;
  return true;
}

/** A stop waits for the server to say goodbye while it is still closing
 *  forks; it gives up after this long with no volume call, or STOP_MAX_MS. */
const STOP_IDLE_MS = 2000;
const STOP_MAX_MS = 60_000;
/** After serverStop: the port stays up until the station has been quiet this
 *  long (its CloseSess frames on their way to the LAN), at most FLUSH_MAX_MS. */
const FLUSH_QUIET_MS = 150;
const FLUSH_MAX_MS = 1000;
/** A stop with Macs connected warns them first: the AFP shutdown attention
 *  (with a server message), then this many seconds before the sessions
 *  close. Its point is the message: a System 7.5 Mac shows "The file server
 *  is closing down in 1 minute(s)" (AFP counts whole minutes) and the
 *  reason at once, then "The file server's connection has unexpectedly
 *  closed down" when the session ends. Kept short: when the change unshared
 *  the folder, the Mac's calls in the grace are refused (the share is gone
 *  at once), and each refusal is an access-privileges alert on the Mac. */
export const STOP_GRACE_S = 2;
/** The station keeps running this long after the last guest leaves. */
export const STATION_LINGER_MS = 30_000;
/** After the worker dies: retry after this long, at most this many times. */
const RETRY_MS = 5000;
const RETRIES = 3;

/** The station: the worker and its port. */
interface Station {
  readonly client: StationClient;
  port: { detach(): void } | null;
  readonly frames: ReadableStreamDefaultController<Uint8Array>;
  /** Stopping or stopped: a worker death is no longer news. */
  dead: boolean;
  /** The port is gone: frames are dropped. Set only after a stop's last
   *  frames (CloseSess to each Mac) have left. */
  detached: boolean;
  /** When the station last sent a frame (for the stop's flush). */
  lastFrameAt: number;
  /** The server running on it, if any. */
  server: Server | null;
}

/** The server role on the station. */
interface Server {
  readonly key: string;
  readonly host: VolumeHost;
  /** Stopping or stopped: session events are no longer news. */
  dead: boolean;
  /** The server's sessions, by id (the session events, and serverSessions). */
  readonly sessions: Map<number, ServerSession>;
  readonly serverName: string;
  address: string | null;
}

export class AppleTalkService {
  readonly #deps: ServiceDeps;
  #status: AppleTalkStatus = OFF;
  #station: Station | null = null;
  #client: ClientRole | null = null;
  #peerGateway: PeerGatewayRole | null = null;
  #chain: Promise<void> = Promise.resolve();
  #unsubscribe: (() => void)[] = [];
  #failures = 0;
  #retry: unknown = null;
  #linger: unknown = null;
  /** Active interactive holds (AfterTalk app, aft CLI, mounted AFP shares) that
   *  keep the station running on the virtual LAN even with no VM guest attached. */
  #holds = 0;
  /** When the LAN last had no guest while the station ran (null: it has). */
  #noGuestsSince: number | null = null;
  #disposed = false;

  constructor(deps: ServiceDeps) {
    this.#deps = deps;
  }

  get status(): AppleTalkStatus {
    return this.#status;
  }

  /** Whether the station is running now (the debug dump). */
  get stationRunning(): boolean {
    return !!this.#station && !this.#station.dead;
  }

  /** Live station request access while the station is running, or null. */
  stationAccess(): StationAccess | null {
    const station = this.#station;
    if (!station || station.dead) return null;
    return this.#access(station);
  }

  /**
   * Acquires an on-demand hold on the AppleTalk station so interactive tools
   * (the AfterTalk app, `aft` CLI, mounted AFP volumes) can use AppleTalk on
   * the virtual LAN even when no VM guest is currently attached. Call the
   * returned function to release the hold.
   */
  acquireHold(): () => void {
    this.#holds++;
    let released = false;
    void this.reconcile();
    return () => {
      if (released) return;
      released = true;
      this.#holds = Math.max(0, this.#holds - 1);
      void this.reconcile();
    };
  }

  /** Attaches the client role; it hears the station come and go from now. */
  setClientRole(role: ClientRole | null): void {
    this.#client = role;
    const station = this.#station;
    if (role && station && !station.dead) role.up(this.#access(station));
  }

  /** Attaches the YoreNet-neighbors-in-Chooser gateway. */
  setPeerGateway(gateway: PeerGatewayRole | null): void {
    this.#peerGateway = gateway;
    const station = this.#station;
    if (gateway && station && !station.dead) {
      const peerHost = this.#peerHost(station);
      if (peerHost) gateway.up(peerHost);
    }
  }

  /** Starts following the LAN and sharing; reconciles at once. */
  start(): void {
    const lan = this.#deps.lan;
    if (!lan) {
      this.#set({ ...OFF, state: "unavailable", reason: "This computer has no Yore LAN." });
      console.warn("[appletalk] unavailable: no virtual network is bound on this host");
      return;
    }
    this.#unsubscribe.push(
      lan.onChange(() => {
        this.#client?.lanChanged(lan.state());
        void this.reconcile();
      }),
    );
    this.#unsubscribe.push(
      this.#deps.sharing.onChange(() => {
        void this.reconcile();
      }),
    );
    void this.reconcile();
  }

  /** Stops the server and the station and stops following changes. */
  dispose(): Promise<void> {
    this.#disposed = true;
    for (const off of this.#unsubscribe.splice(0)) off();
    this.#clearRetry();
    this.#clearLinger();
    return this.#enqueue(() => this.#stopStation("off", null, null));
  }

  /** Brings the station and server in line with the LAN and sharing (queued). */
  reconcile(): Promise<void> {
    return this.#enqueue(() => this.#step());
  }

  #enqueue(step: () => Promise<void>): Promise<void> {
    const next = this.#chain.then(step, step).catch((error: unknown) => {
      console.warn("[appletalk] reconcile failed:", error);
    });
    this.#chain = next;
    return next;
  }

  #set(status: AppleTalkStatus): void {
    if (JSON.stringify(status) === JSON.stringify(this.#status)) return;
    this.#status = status;
    dbg("state", status.state, status.reason ?? "", status.serverName ?? "", status.address ?? "");
    this.#deps.setStatus(status);
  }

  get #timers() {
    return (
      this.#deps.timers ?? {
        setTimeout: (fn: () => void, ms: number): unknown => setTimeout(fn, ms),
        clearTimeout: (h: unknown) => {
          clearTimeout(h as ReturnType<typeof setTimeout>);
        },
      }
    );
  }

  /** Why the station should not run, or null when it should. */
  #stationBlocker(lan: LanState): string | null {
    if (!lan.enabled) return "The virtual network is off.";
    if (lan.guests > 0 || this.#holds > 0) {
      this.#noGuestsSince = null;
      this.#clearLinger();
      return null;
    }
    const station = this.#station;
    if (!station || station.dead) return "No virtual machine is on the Yore LAN.";
    // The last guest left: keep the station a while (a VM restarting).
    const linger = this.#deps.stationLingerMs ?? STATION_LINGER_MS;
    const now = Date.now();
    this.#noGuestsSince ??= now;
    if (now - this.#noGuestsSince >= linger) return "No virtual machine is on the Yore LAN.";
    if (this.#linger === null)
      this.#linger = this.#timers.setTimeout(
        () => {
          this.#linger = null;
          void this.reconcile();
        },
        linger - (now - this.#noGuestsSince),
      );
    return null;
  }

  /** Why the server should not run, or null when it should. */
  #serverBlocker(lan: LanState, sharing: SharingState): string | null {
    if (!lan.enabled) return "The virtual network is off.";
    if (!sharing.on) return "File Sharing is off.";
    if (!sharing.folders.length) return "No folders are shared.";
    if (!sharing.name.trim()) return "This computer has no name yet.";
    if (lan.guests === 0 && this.#holds === 0) return "No virtual machine is on the Yore LAN.";
    return null;
  }

  async #step(): Promise<void> {
    if (this.#disposed || !this.#deps.lan) return;
    const lan = this.#deps.lan.state();
    const sharing = this.#deps.sharing.state();
    const stationBlocker = this.#stationBlocker(lan);
    const blocker = this.#serverBlocker(lan, sharing);
    const volumes = blocker
      ? []
      : volumeSpecs(sharing.folders, (p) => this.#deps.vfs.isWritablePath(p), sharing.home);
    const name = toMacName(sharing.name.trim());
    const key = JSON.stringify({ name, volumes });
    const station = this.#station;
    const server = station?.server ?? null;
    if (server && !server.dead && !blocker && server.key === key && !stationBlocker) return;
    if (station && server) {
      // Why the Macs connected now are about to lose the server: told to
      // them (the AFP server message) and to the user (a notice).
      const why =
        blocker ??
        stationBlocker ??
        (server.serverName !== name
          ? `This computer is now named “${name}”.`
          : "The shared folders changed.");
      await this.#stopServer(station, why);
    }
    if (station && stationBlocker) {
      await this.#stopStation(blocker ? "off" : "starting", blocker, stationBlocker);
    }
    if (blocker && this.#status.state !== "unavailable") this.#set({ ...OFF, reason: blocker });
    if (stationBlocker) return;
    if (this.#retry !== null) return; // a retry after a failure is pending
    const running =
      this.#station && !this.#station.dead ? this.#station : await this.#startStation();
    if (!running || blocker) return;
    await this.#startServer(running, key, name, volumes);
  }

  #access(station: Station): StationAccess {
    return {
      request: (op, payload) => {
        if (station.dead || this.#station !== station)
          return Promise.reject(new Error("the AppleTalk station stopped"));
        return station.client.request(op, payload);
      },
      serverAddress: () => station.server?.address ?? null,
      isOwnAddress: (address) =>
        station.server?.address === address ||
        (this.#peerGateway?.ownAddresses().has(address) ?? false),
    };
  }

  #peerHost(station: Station): PeerStationHost | null {
    const c = station.client;
    if (!c.openPeer || !c.closePeer || !c.requestStation || !c.volumeReplyStation) return null;
    return {
      openPeer: (id, mac, logLevel, onVolumeCall) =>
        c.openPeer
          ? c.openPeer(id, mac, logLevel, onVolumeCall)
          : Promise.reject(new Error("peer stations not supported")),
      closePeer: (id) => {
        c.closePeer?.(id);
      },
      requestStation: (id, op, payload) =>
        c.requestStation
          ? c.requestStation(id, op, payload)
          : Promise.reject(new Error("peer stations not supported")),
      volumeReplyStation: (id, record) => {
        c.volumeReplyStation?.(id, record);
      },
    };
  }

  /** Spawns the worker, opens the station and attaches its port; null when
   *  it could not (the status says why). */
  async #startStation(): Promise<Station | null> {
    let frames!: ReadableStreamDefaultController<Uint8Array>;
    const readable = new ReadableStream<Uint8Array>({
      start(controller) {
        frames = controller;
      },
    });
    let station: Station | null = null;
    let client: StationClient;
    try {
      client = this.#deps.spawn({
        frame: (bytes) => {
          if (!station || station.detached) return;
          station.lastFrameAt = Date.now();
          station.frames.enqueue(bytes);
        },
        volumeCall: (record) => {
          const host = station?.server?.host;
          if (!host) return;
          void host.handle(decodeRecord(record)).then((reply) => {
            client.volumeReply(reply);
          });
        },
        log: (level, text) => {
          dbg(`engine${String(level)}`, text);
          if (engineLogShown(level, text)) console.warn("[appletalk] engine:", text);
        },
        turn: (stats) => {
          dbg("turn", stats);
        },
        sessionOpened: (session) => {
          const server = station?.server;
          if (!server || server.dead) return;
          dbg("session", "opened", session.id, `${String(session.net)}.${String(session.node)}`);
          server.sessions.set(session.id, session);
          this.#publishMacs(server);
        },
        sessionClosed: (id, reason) => {
          const server = station?.server;
          if (!server) return;
          dbg("session", "closed", id, `reason ${String(reason)}`);
          server.sessions.delete(id);
          if (!server.dead) this.#publishMacs(server);
        },
        clientLost: (handle, reason) => {
          if (!station || station.dead) return;
          dbg("client", "sessionLost", handle, `reason ${String(reason)}`);
          this.#client?.sessionLost(handle, reason);
        },
        clientAttention: (handle, attention) => {
          if (!station || station.dead) return;
          dbg("client", "attention", handle, attention);
          this.#client?.attention(handle, attention);
        },
        died: (error) => {
          this.#died(station, error);
        },
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.#set({
        ...OFF,
        state: "unavailable",
        reason: `The AppleTalk station cannot run here: ${reason}`,
      });
      console.warn("[appletalk] unavailable:", reason);
      return null;
    }
    station = {
      client,
      port: null,
      frames,
      dead: false,
      detached: false,
      lastFrameAt: 0,
      server: null,
    };
    this.#station = station;
    try {
      dbg("worker", "open", STATION_MAC);
      client.setTrace(debugOn());
      await client.open(STATION_MAC_BYTES, engineLogLevel());
      const lan = this.#deps.lan;
      if (!lan) throw new Error("virtual network is not bound");
      const port = await lan.attach(
        {
          readable,
          writable: new WritableStream<Uint8Array>({
            write: (frame) => {
              client.sendFrame(frame);
            },
          }),
        },
        STATION_MAC,
      );
      station.port = port;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn("[appletalk] the station did not start:", reason);
      await this.#stopStation("error", reason, null);
      this.#scheduleRetry();
      return null;
    }
    this.#client?.up(this.#access(station));
    const peerHost = this.#peerHost(station);
    if (peerHost) this.#peerGateway?.up(peerHost);
    return station;
  }

  async #startServer(
    station: Station,
    key: string,
    name: string,
    volumes: VolumeSpec[],
  ): Promise<void> {
    this.#set({ ...OFF, state: "starting", serverName: name, volumes: volumes.map((v) => v.name) });
    const host = new VolumeHost({
      vfs: this.#deps.vfs,
      volumes,
      desktopDb: this.#deps.desktopDb,
      log: (line) => {
        dbg("volume", line);
      },
      warn: (line) => {
        console.warn("[appletalk] volume:", line);
      },
      tell: ({ title, text }) => {
        this.#deps.notify?.(text, title);
      },
      // Asked at every call: a folder unshared mid-session stops serving at
      // once, before the restart the change also causes.
      isShared: (path) => {
        const sharing = this.#deps.sharing.state();
        return (
          sharing.on &&
          sharing.folders.some((f) => (f === "/" ? sharing.home : sharing.home + f) === path)
        );
      },
    });
    const server: Server = {
      key,
      host,
      dead: false,
      sessions: new Map(),
      serverName: name,
      address: null,
    };
    station.server = server;
    try {
      const payload = VolumeHost.encodeServerStart(name, volumes, {
        hostsDesktop: !!this.#deps.desktopDb,
        canMove: !!this.#deps.vfs.whole,
      });
      dbg(
        "request",
        "serverStart",
        name,
        volumes.map((v) => `${String(v.volumeID)}:${v.name}${v.readOnly ? " (ro)" : ""}`),
      );
      const response = await station.client.request(OP.serverStart, payload);
      if (response.status !== 0)
        throw new Error(
          `the server did not start (${String(response.status)}: ${new TextDecoder().decode(response.payload)})`,
        );
      const r = new RecordReader(response.payload);
      const network = r.u16();
      const node = r.u8();
      server.address = `${String(network)}.${String(node)}`;
      this.#failures = 0;
      this.#set({
        state: "serving",
        serverName: name,
        address: server.address,
        volumes: volumes.map((v) => v.name),
        reason: null,
        macs: macsOf(server.sessions),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn("[appletalk] start failed:", reason);
      // The station may be fine (only the server refused): stop the server
      // and keep the station for the client role; a dead worker has already
      // been handled by #died.
      if (station.server === server) {
        server.dead = true;
        station.server = null;
        await host.close();
      }
      this.#set({ ...OFF, state: "error", reason });
      this.#scheduleRetry();
    }
  }

  /** Debug only: a raw request on the running station. */
  debugRequest(op: number, payload: Uint8Array): Promise<{ status: number; payload: Uint8Array }> {
    const station = this.#station;
    if (!station || station.dead) return Promise.reject(new Error("no station"));
    return station.client.request(op, payload);
  }

  /** Stores what the Macs have written so far; resolves when that is done. */
  async stored(): Promise<void> {
    await this.#station?.server?.host.stored();
  }

  /** Files a Mac is writing now (a copy in progress): what a stop would
   *  leave unfinished. */
  get filesBeingWritten(): number {
    const server = this.#station?.server;
    return server && !server.dead ? server.host.filesBeingWritten : 0;
  }

  /** The status's `macs` from the running server's sessions. */
  #publishMacs(server: Server): void {
    if (this.#station?.server !== server || this.#status.state !== "serving") return;
    this.#set({ ...this.#status, macs: macsOf(server.sessions) });
  }

  /** Asks the engine for its sessions (serverSessions): the events only add
   *  and remove; this is the server's own list. Kept as it was when the
   *  engine does not answer. */
  async #refreshSessions(station: Station, server: Server): Promise<void> {
    try {
      const response = await station.client.request(OP.serverSessions);
      if (response.status !== 0) return;
      const r = new RecordReader(response.payload);
      const sessions = Array.from({ length: r.u16() }, () => readServerSession(r));
      server.sessions.clear();
      for (const session of sessions) server.sessions.set(session.id, session);
    } catch (error) {
      dbg("request", "serverSessions failed", String(error));
    }
  }

  /**
   * Stops the server role, ordered (rules: .claude/rules/appletalk.md).
   * With Macs connected and the LAN still carrying their frames, they are
   * warned first: serverStop with a STOP_GRACE_S grace period and `why` as
   * the server message, so each Mac shows the server's shutdown alert
   * before its session closes; and the user is told, in a notice, that
   * those Macs are being disconnected. With the LAN gone (network off, the
   * last guest shut down) nothing would reach them: it stops at once, and
   * says nothing when it was the user who switched the last Mac off.
   * Then the volumes finish every call already handed in and store what the
   * Macs had written. The station stays.
   */
  async #stopServer(station: Station, why: string | null): Promise<void> {
    const server = station.server;
    if (!server) return;
    server.dead = true;
    if (station.client.alive && !station.dead) {
      await this.#refreshSessions(station, server);
      const lan = this.#deps.lan?.state();
      const macs = server.sessions.size;
      const graceful = macs > 0 && !!lan?.enabled && lan.guests > 0 && why !== null;
      const grace = this.#deps.stopGraceS ?? STOP_GRACE_S;
      if (macs > 0 && why !== null && (graceful || !lan?.enabled)) {
        const who =
          macs === 1
            ? `1 Mac ${graceful ? "is being" : "was"}`
            : `${String(macs)} Macs ${graceful ? "are being" : "were"}`;
        this.#deps.notify?.(`${who} disconnected from “${server.serverName}”. ${why}`);
      }
      const payload = graceful ? new RecordWriter().u32(grace).str(why).done() : new Uint8Array(0);
      dbg(
        "request",
        "serverStop",
        graceful ? `grace ${String(grace)} s: ${why}` : "at once",
        `${String(macs)} Macs`,
      );
      // serverStop completes once the engine has closed every session's
      // forks (one at a time) and the host has answered every volume call;
      // wait while it is still doing that.
      const answer = await server.host.stopping(
        () => station.client.request(OP.serverStop, payload),
        STOP_IDLE_MS,
        STOP_MAX_MS,
        graceful ? grace * 1000 : 0,
      );
      dbg("request", "serverStop", answer ? answer.status : "no answer");
      // Its CloseSess frames are on their way while the port stays up.
      if (station.port) await this.#flushFrames(station);
    }
    // What a Mac has written is stored before the stop completes.
    await server.host.close();
    if (station.server === server) station.server = null;
  }

  /**
   * Stops the station: the server first (ordered, above), then the client
   * role closes its sessions (the volumes it mounted unmount through the
   * Neighbors service), the port stays until the station's last frames have
   * left (a bounded flush), and the worker goes.
   */
  async #stopStation(
    state: AppleTalkState,
    reason: string | null,
    why: string | null,
  ): Promise<void> {
    const station = this.#station;
    this.#clearLinger();
    this.#noGuestsSince = null;
    if (station) {
      if (station.server) await this.#stopServer(station, why ?? reason);
      const lan = this.#deps.lan?.state();
      const lanUp = !!lan?.enabled && lan.guests > 0;
      if (station.client.alive && !station.dead && this.#peerGateway) {
        try {
          await this.#peerGateway.stopping(lanUp);
        } catch (error) {
          dbg("peer-gateway", "stopping failed", String(error));
        }
        if (station.port) await this.#flushFrames(station);
      }
      if (station.client.alive && !station.dead && this.#client) {
        try {
          await this.#client.stopping(lanUp);
        } catch (error) {
          dbg("client", "stopping failed", String(error));
        }
        if (station.port) await this.#flushFrames(station);
      }
      station.dead = true;
      this.#station = null;
      this.#peerGateway?.down();
      this.#client?.down(reason ?? why ?? "The AppleTalk station stopped.");
      station.detached = true;
      station.port?.detach();
      try {
        station.frames.close();
      } catch {
        /* already errored */
      }
      await station.client.close();
      dbg("worker", "closed");
    }
    this.#set({ ...OFF, state, reason });
  }

  /** Waits until the station's frames have been read from the port's
   *  stream and it has sent nothing for FLUSH_QUIET_MS, at most FLUSH_MAX_MS. */
  async #flushFrames(station: Station): Promise<void> {
    const end = Date.now() + FLUSH_MAX_MS;
    for (;;) {
      const now = Date.now();
      const drained = (station.frames.desiredSize ?? 1) >= 1;
      const quietFor = now - station.lastFrameAt;
      if ((drained && quietFor >= FLUSH_QUIET_MS) || now >= end) break;
      const wait = Math.max(10, Math.min(FLUSH_QUIET_MS - quietFor, end - now));
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
    dbg(
      "worker",
      "flushed",
      station.frames.desiredSize,
      `${String(Date.now() - station.lastFrameAt)} ms quiet`,
    );
  }

  #died(station: Station | null, error: Error): void {
    if (!station || station.dead || this.#station !== station) return;
    console.warn("[appletalk] station worker died:", error.message);
    // Everything in flight on it is already rejected (client.ts); the
    // client role's sessions are gone with it.
    station.dead = true;
    if (station.server) station.server.dead = true;
    this.#peerGateway?.down();
    this.#client?.down(`The AppleTalk station stopped: ${error.message}`);
    void this.#enqueue(async () => {
      if (this.#station !== station) return;
      // The worker is gone: nothing to ask it. The volumes still finish.
      const server = station.server;
      station.server = null;
      if (server) await server.host.close();
      this.#station = null;
      station.detached = true;
      station.port?.detach();
      try {
        station.frames.close();
      } catch {
        /* already errored */
      }
      await station.client.close();
      this.#set({
        ...OFF,
        state: "error",
        reason: `The AppleTalk station stopped: ${error.message}`,
      });
      this.#scheduleRetry();
    });
  }

  #scheduleRetry(): void {
    if (this.#disposed || ++this.#failures > RETRIES) return;
    this.#clearRetry();
    this.#retry = this.#timers.setTimeout(() => {
      this.#retry = null;
      void this.reconcile();
    }, RETRY_MS);
  }

  #clearRetry(): void {
    if (this.#retry !== null) this.#timers.clearTimeout(this.#retry);
    this.#retry = null;
  }

  #clearLinger(): void {
    if (this.#linger !== null) this.#timers.clearTimeout(this.#linger);
    this.#linger = null;
  }
}

/** The status's view of the server's sessions: oldest first. */
function macsOf(sessions: ReadonlyMap<number, ServerSession>): AppleTalkMac[] {
  return [...sessions.values()]
    .sort((a, b) => a.since - b.since || a.id - b.id)
    .map((s) => ({
      session: s.id,
      address: `${String(s.net)}.${String(s.node)}`,
      since: s.since,
    }));
}
