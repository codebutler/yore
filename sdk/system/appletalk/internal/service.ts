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
import { decodeRecord, OP, RecordReader, RecordWriter } from "./records.ts";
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
}

export const OFF: AppleTalkStatus = {
  state: "off",
  serverName: null,
  address: null,
  volumes: [],
  reason: null,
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
  /** /Home-relative shared folders, as sharing stores them. */
  readonly folders: readonly string[];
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
    this.#unsubscribe.push(lan.onChange(() => this.reconcile()));
    this.#unsubscribe.push(this.#deps.sharing.onChange(() => this.reconcile()));
    this.reconcile();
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
      : volumeSpecs(sharing.folders, (p) => this.#deps.vfs.isWritablePath(p));
    const name = toMacName(sharing.name.trim());
    const key = JSON.stringify({ name, volumes });
    if (this.#running && !this.#running.dead && !blocker && this.#running.key === key) return;
    if (this.#running) await this.#stop(blocker ? "off" : "starting", blocker);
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
      log: (line) => dbg("volume", line),
      warn: (line) => console.warn("[appletalk] volume:", line),
      // Asked at every call: a folder unshared mid-session stops serving at
      // once, before the restart the change also causes.
      isShared: (path) => {
        const sharing = this.#deps.sharing.state();
        return (
          sharing.on && sharing.folders.some((f) => (f === "/" ? "/Home" : "/Home" + f) === path)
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
          void host.handle(decodeRecord(record)).then((reply) => client.volumeReply(reply));
        },
        log: (level, text) => {
          dbg(`engine${level}`, text);
          if (engineLogShown(level, text)) console.warn("[appletalk] engine:", text);
        },
        turn: (stats) => dbg("turn", stats),
        died: (error) => this.#died(running, error),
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
    };
    this.#running = running;
    try {
      dbg("worker", "open", STATION_MAC);
      client.setTrace(debugOn());
      await client.open(STATION_MAC_BYTES, debugOn() ? 1 : 3);
      const port = this.#deps.lan!.attach(
        {
          readable,
          writable: new WritableStream<Uint8Array>({
            write: (frame) => client.sendFrame(frame),
          }),
        },
        STATION_MAC,
      );
      running.port = port;
      const payload = VolumeHost.encodeVolumes(new RecordWriter().str(name), volumes).done();
      dbg(
        "request",
        "serverStart",
        name,
        volumes.map((v) => `${v.volumeID}:${v.name}${v.readOnly ? " (ro)" : ""}`),
      );
      const response = await client.request(OP.serverStart, payload);
      if (response.status !== 0)
        throw new Error(
          `the server did not start (${response.status}: ${new TextDecoder().decode(response.payload)})`,
        );
      const r = new RecordReader(response.payload);
      const network = r.u16();
      const node = r.u8();
      this.#failures = 0;
      this.#set({
        state: "serving",
        serverName: name,
        address: `${network}.${node}`,
        volumes: volumes.map((v) => v.name),
        reason: null,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn("[appletalk] start failed:", reason);
      await this.#stop("error", reason);
      this.#scheduleRetry();
    }
  }

  async #stop(state: AppleTalkState, reason: string | null): Promise<void> {
    const running = this.#running;
    this.#running = null;
    if (running) {
      running.dead = true;
      if (running.client.alive) {
        // The engine ends its sessions, closing their open forks one at a
        // time; each close is a commit. Wait while it is still doing that.
        const answer = await running.host.stopping(
          () => running.client.request(OP.serverStop),
          STOP_IDLE_MS,
          STOP_MAX_MS,
        );
        dbg("request", "serverStop", answer ? answer.status : "no answer");
      }
      // In order: the engine has ended its sessions — sending each Mac a
      // CloseSess, so it disconnects at once instead of waiting out its
      // session timer — and closed their forks through validated commits,
      // or ran out of time. The port stays attached until those frames have
      // left (a bounded flush); then the volumes finish every call already
      // handed in — answering the still-running station — and release the
      // rest; only then does the station go. So a Mac's last write is
      // stored before the stop completes, or the failure is a console
      // warning, and nothing after the detach reaches the wire.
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
      `${Date.now() - running.lastFrameAt} ms quiet`,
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
        clearTimeout: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>),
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
