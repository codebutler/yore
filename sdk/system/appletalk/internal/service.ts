import { requiredValue as checkedInvariant } from "../../../platform/required-value.ts";
// The AppleTalk file server's run state: when to run the station, and how to
// start, restart and stop it. Everything it touches is injected (the LAN,
// sharing, the VFS, the worker), so its state machine is tested headless with
// doubles; sdk/system/appletalk.ts wires the real ones.
//
// It runs the server exactly while all of these hold, and reconciles (one
// step at a time, never two at once) whenever any of them changes:
//   - the virtual network is on and at least one guest is attached to it
//     (a desktop that never runs a VM never loads the engine);
//   - File Sharing is on, with at least one shared folder;
//   - the computer has a name.
// A change of name or folders restarts it, so the Chooser shows the new ones.

import type { StationClient, StationHandlers } from "./client.ts";
import { dbg, debugOn } from "./debug.ts";
import { toMacName } from "./names.ts";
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
}

export interface SharingState {
  readonly on: boolean;
  /** Shared folders relative to `home`, as sharing stores them. */
  readonly folders: readonly string[];
  /** The home folder the shared folders are relative to. */
  readonly home: string;
  readonly name: string;
}

export interface ServiceDeps {
  /** The LAN, or null when this host has none (native): "unavailable". */
  lan: {
    state(): LanState;
    onChange(fn: () => void): () => void;
    attach(
      stream: { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> },
      mac: string,
    ): { detach(): void };
  } | null;
  sharing: {
    state(): SharingState;
    onChange(fn: () => void): () => void;
  };
  vfs: VolumeVfs;
  /** A station worker client; throws when this host binds no workers. */
  spawn(handlers: StationHandlers): StationClient;
  setStatus(status: AppleTalkStatus): void;
  /** A notice for the user that needs no answer (Macs being disconnected). */
  notify?(text: string): void;
  /** Tests only: a shorter STOP_GRACE_S. */
  stopGraceS?: number;
  timers?: {
    setTimeout(fn: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
}

/**
 * Whether an engine log line is shown with debugging off (with it on,
 * every line is in the `[appletalk]` trace anyway). Warnings and errors
 * are (levels 3 and 4: 0 trace … 4 error), except two kinds a Finder
 * causes all the time, which are the protocol working:
 * - a failed volume call ("OpenFork failed: AFPVolumeError(resultCode:
 *   -5018 …)"). That is the engine repeating the host's own reply; the
 *   volume host shows the real faults among them itself (VolumeHost's
 *   `warn`), and a "no .Timbuktu Host" or a drop-box refusal is not one;
 * - an AFP command the server does not offer ("Unsupported AFP command:
 *   0x30"), which a Mac asks for and copes without.
 * Worker death and start/stop failures are reported by the service itself.
 */
export function engineLogShown(level: number, text: string): boolean {
  if (level < 3) return false;
  if (/\bAFPVolumeError\(resultCode: -?\d+/.test(text)) return false;
  if (/\bUnsupported AFP command\b/.test(text)) return false;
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
/** After the worker dies: retry after this long, at most this many times. */
const RETRY_MS = 5000;
const RETRIES = 3;

interface Running {
  readonly key: string;
  readonly client: StationClient;
  readonly host: VolumeHost;
  port: { detach(): void } | null;
  readonly frames: ReadableStreamDefaultController<Uint8Array>;
  /** Stopping or stopped: a worker death is no longer news. */
  dead: boolean;
  /** The port is gone: frames are dropped. Set only after a stop's last
   *  frames (CloseSess to each Mac) have left. */
  detached: boolean;
  /** When the station last sent a frame (for the stop's flush). */
  lastFrameAt: number;
  /** The server's sessions, by id (the session events, and serverSessions). */
  readonly sessions: Map<number, ServerSession>;
  readonly serverName: string;
}

export class AppleTalkService {
  readonly #deps: ServiceDeps;
  #status: AppleTalkStatus = OFF;
  #running: Running | null = null;
  #chain: Promise<void> = Promise.resolve();
  #unsubscribe: (() => void)[] = [];
  #failures = 0;
  #retry: unknown = null;
  #disposed = false;

  constructor(deps: ServiceDeps) {
    this.#deps = deps;
  }

  get status(): AppleTalkStatus {
    return this.#status;
  }

  /** Starts following the LAN and sharing; reconciles at once. */
  start(): void {
    const lan = this.#deps.lan;
    if (!lan) {
      this.#set({ ...OFF, state: "unavailable", reason: "This computer has no Yore LAN." });
      console.warn("[appletalk] unavailable: no virtual network is bound on this host");
      return;
    }
    const reconcile = () => {
      this.reconcile().catch((error: unknown) => {
        // The queue reports ordinary step failures; a failed report is still
        // an uncaught host callback error, with its original identity.
        queueMicrotask(() => {
          throw error;
        });
      });
    };
    this.#unsubscribe.push(lan.onChange(reconcile));
    this.#unsubscribe.push(this.#deps.sharing.onChange(reconcile));
    reconcile();
  }

  /** Stops the server and stops following changes. */
  dispose(): Promise<void> {
    this.#disposed = true;
    for (const off of this.#unsubscribe.splice(0)) off();
    this.#clearRetry();
    return this.#enqueue(() => this.#stop("off", null));
  }

  /** Brings the server in line with the LAN and sharing (queued). */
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

  /** Why the server should not run, or null when it should. */
  #blocker(lan: LanState, sharing: SharingState): string | null {
    if (!lan.enabled) return "The virtual network is off.";
    if (!sharing.on) return "File Sharing is off.";
    if (!sharing.folders.length) return "No folders are shared.";
    if (!sharing.name.trim()) return "This computer has no name yet.";
    if (lan.guests === 0) return "No virtual machine is on the Yore LAN.";
    return null;
  }

  async #step(): Promise<void> {
    if (this.#disposed || !this.#deps.lan) return;
    const lan = this.#deps.lan.state();
    const sharing = this.#deps.sharing.state();
    const blocker = this.#blocker(lan, sharing);
    const volumes = blocker
      ? []
      : volumeSpecs(sharing.folders, (p) => this.#deps.vfs.isWritablePath(p), sharing.home);
    const name = toMacName(sharing.name.trim());
    const key = JSON.stringify({ name, volumes });
    const running = this.#running;
    if (running && !running.dead && !blocker && running.key === key) return;
    if (running) {
      // Why the Macs connected now are about to lose the server: told to
      // them (the AFP server message) and to the user (a notice).
      const why =
        blocker ??
        (running.serverName !== name
          ? `This computer is now named “${name}”.`
          : "The shared folders changed.");
      await this.#stop(blocker ? "off" : "starting", blocker, why);
    }
    if (blocker) {
      this.#set({ ...OFF, reason: blocker });
      return;
    }
    if (this.#retry !== null) return; // a retry after a failure is pending
    await this.#start(key, name, volumes);
  }

  async #start(key: string, name: string, volumes: VolumeSpec[]): Promise<void> {
    this.#set({ ...OFF, state: "starting", serverName: name, volumes: volumes.map((v) => v.name) });
    const host = new VolumeHost({
      vfs: this.#deps.vfs,
      volumes,
      log: (line) => {
        dbg("volume", line);
      },
      warn: (line) => {
        console.warn("[appletalk] volume:", line);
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
    let frames!: ReadableStreamDefaultController<Uint8Array>;
    const readable = new ReadableStream<Uint8Array>({
      start(controller) {
        frames = controller;
      },
    });
    let running: Running | null = null;
    let client: StationClient;
    try {
      client = this.#deps.spawn({
        frame: (bytes) => {
          if (!running || running.detached) return;
          running.lastFrameAt = Date.now();
          running.frames.enqueue(bytes);
        },
        volumeCall: (record) => {
          host
            .handle(decodeRecord(record))
            .then((reply) => {
              client.volumeReply(reply);
            })
            .catch((error: unknown) => {
              console.warn("[appletalk] volume reply failed:", error);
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
          if (!running || running.dead) return;
          dbg("session", "opened", session.id, `${String(session.net)}.${String(session.node)}`);
          running.sessions.set(session.id, session);
          this.#publishMacs(running);
        },
        sessionClosed: (id, reason) => {
          if (!running) return;
          dbg("session", "closed", id, `reason ${String(reason)}`);
          running.sessions.delete(id);
          if (!running.dead) this.#publishMacs(running);
        },
        died: (error) => {
          this.#died(running, error);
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
      return;
    }
    running = {
      key,
      client,
      host,
      port: null,
      frames,
      dead: false,
      detached: false,
      lastFrameAt: 0,
      sessions: new Map(),
      serverName: name,
    };
    this.#running = running;
    try {
      dbg("worker", "open", STATION_MAC);
      client.setTrace(debugOn());
      await client.open(STATION_MAC_BYTES, debugOn() ? 1 : 3);
      const port = checkedInvariant(this.#deps.lan, "required this.#deps.lan").attach(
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
      running.port = port;
      const payload = VolumeHost.encodeServerStart(name, volumes);
      dbg(
        "request",
        "serverStart",
        name,
        volumes.map((v) => `${String(v.volumeID)}:${v.name}${v.readOnly ? " (ro)" : ""}`),
      );
      const response = await client.request(OP.serverStart, payload);
      if (response.status !== 0)
        throw new Error(
          `the server did not start (${String(response.status)}: ${new TextDecoder().decode(response.payload)})`,
        );
      const r = new RecordReader(response.payload);
      const network = r.u16();
      const node = r.u8();
      this.#failures = 0;
      this.#set({
        state: "serving",
        serverName: name,
        address: `${String(network)}.${String(node)}`,
        volumes: volumes.map((v) => v.name),
        reason: null,
        macs: macsOf(running.sessions),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn("[appletalk] start failed:", reason);
      await this.#stop("error", reason);
      this.#scheduleRetry();
    }
  }

  /** Files a Mac is writing now (a copy in progress): what a stop would
   *  leave unfinished, and so remove. */
  get filesBeingWritten(): number {
    const running = this.#running;
    return running && !running.dead ? running.host.filesBeingWritten : 0;
  }

  /** The status's `macs` from the running server's sessions. */
  #publishMacs(running: Running): void {
    if (this.#running !== running || this.#status.state !== "serving") return;
    this.#set({ ...this.#status, macs: macsOf(running.sessions) });
  }

  /** Asks the engine for its sessions (serverSessions): the events only add
   *  and remove; this is the server's own list. Kept as it was when the
   *  engine does not answer. */
  async #refreshSessions(running: Running): Promise<void> {
    try {
      const response = await running.client.request(OP.serverSessions);
      if (response.status !== 0) return;
      const r = new RecordReader(response.payload);
      const sessions = Array.from({ length: r.u16() }, () => readServerSession(r));
      running.sessions.clear();
      for (const session of sessions) running.sessions.set(session.id, session);
    } catch (error) {
      dbg("request", "serverSessions failed", String(error));
    }
  }

  /**
   * Stops the running server, ordered (rules: .claude/rules/appletalk.md).
   * With Macs connected and the LAN still carrying their frames, they are
   * warned first: serverStop with a STOP_GRACE_S grace period and `why` as
   * the server message, so each Mac shows the server's shutdown alert
   * before its session closes; and the user is told, in a notice, that
   * those Macs are being disconnected. With the LAN gone (network off, the
   * last guest shut down) nothing would reach them: it stops at once.
   */
  async #stop(
    state: AppleTalkState,
    reason: string | null,
    why: string | null = null,
  ): Promise<void> {
    const running = this.#running;
    this.#running = null;
    if (running) {
      running.dead = true;
      if (running.client.alive) {
        await this.#refreshSessions(running);
        const lan = this.#deps.lan?.state();
        const macs = running.sessions.size;
        const graceful = macs > 0 && !!lan?.enabled && lan.guests > 0 && why !== null;
        const grace = this.#deps.stopGraceS ?? STOP_GRACE_S;
        if (macs > 0 && why !== null) {
          const who = macs === 1 ? "1 Mac is" : `${String(macs)} Macs are`;
          this.#deps.notify?.(
            `${who} connected to “${running.serverName}” and ${graceful ? "being" : "was"} disconnected. ${why}`,
          );
        }
        const payload = graceful
          ? new RecordWriter().u32(grace).str(why).done()
          : new Uint8Array(0);
        dbg(
          "request",
          "serverStop",
          graceful ? `grace ${String(grace)} s: ${why}` : "at once",
          `${String(macs)} Macs`,
        );
        // serverStop completes once the engine has closed every session's
        // forks (one at a time) and the host has answered every volume
        // call; wait while it is still doing that.
        const answer = await running.host.stopping(
          () => running.client.request(OP.serverStop, payload),
          STOP_IDLE_MS,
          STOP_MAX_MS,
          graceful ? grace * 1000 : 0,
        );
        dbg("request", "serverStop", answer ? answer.status : "no answer");
      }
      // In order: the engine has ended its sessions — sending each Mac a
      // CloseSess, so it disconnects at once instead of waiting out its
      // session timer — and closed their forks (a write the Mac had not
      // finished is not committed: VolumeHost.stopping), or ran out of
      // time. The port stays attached until those frames have left (a
      // bounded flush); then the volumes finish every call already handed
      // in — answering the still-running station — remove the files a Mac
      // was still writing, and release the rest; only then does the
      // station go. So a Mac's finished write is stored before the stop
      // completes, a half-copied file does not stay in the share, and
      // nothing after the detach reaches the wire.
      if (running.port) await this.#flushFrames(running);
      running.detached = true;
      running.port?.detach();
      try {
        running.frames.close();
      } catch {
        /* already errored */
      }
      await running.host.close();
      await running.client.close();
      dbg("worker", "closed");
    }
    this.#set({ ...OFF, state, reason });
  }

  /** Waits until the station's frames have been read from the port's
   *  stream and it has sent nothing for FLUSH_QUIET_MS, at most FLUSH_MAX_MS. */
  async #flushFrames(running: Running): Promise<void> {
    const end = Date.now() + FLUSH_MAX_MS;
    for (;;) {
      const now = Date.now();
      const drained = (running.frames.desiredSize ?? 1) >= 1;
      const quietFor = now - running.lastFrameAt;
      if ((drained && quietFor >= FLUSH_QUIET_MS) || now >= end) break;
      const wait = Math.max(10, Math.min(FLUSH_QUIET_MS - quietFor, end - now));
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
    dbg(
      "worker",
      "flushed",
      running.frames.desiredSize,
      `${String(Date.now() - running.lastFrameAt)} ms quiet`,
    );
  }

  #died(running: Running | null, error: Error): void {
    if (!running || running.dead || this.#running !== running) return;
    console.warn("[appletalk] station worker died:", error.message);
    void this.#enqueue(async () => {
      if (this.#running !== running) return;
      await this.#stop("error", `The AppleTalk station stopped: ${error.message}`);
      this.#scheduleRetry();
    });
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
}

/** The status's view of the server's sessions: oldest first. */
function macsOf(sessions: ReadonlyMap<number, ServerSession>): AppleTalkMac[] {
  return [...sessions.values()]
    .sort((a, b) => a.since - b.since || a.id - b.id)
    .map((s) => ({ session: s.id, address: `${String(s.net)}.${String(s.node)}`, since: s.since }));
}
