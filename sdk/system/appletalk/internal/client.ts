// The page's thin async client of the station worker (./worker.ts). It
// spawns the module worker lazily, forwards frames and volume replies in,
// and hands frames, volume calls and logs out. If the worker dies, every
// request in flight is rejected, the worker is terminated, and `died` is
// reported; the service decides whether to start a fresh one.

import { workerHost } from "../../../platform/worker-host.ts";
import { ownBuffer, type FromStation, type ToStation } from "./protocol.ts";
import type { ServerSession } from "./records.ts";

/** A thread carrying the protocol (the real worker, or a test double). */
export interface StationTransport {
  post(message: ToStation, transfer?: ArrayBuffer[]): void;
  onMessage(listener: (message: FromStation) => void): void;
  onError(listener: (error: Error) => void): void;
  terminate(): Promise<void>;
}

/** The real module worker, through the desktop's worker host. */
export function workerTransport(): StationTransport {
  const owned = workerHost().createModuleWorker(new URL("./worker.ts", import.meta.url));
  const { worker } = owned;
  return {
    post(message, transfer = []) {
      worker.postMessage(message, transfer);
    },
    onMessage(listener) {
      worker.addEventListener("message", (event: MessageEvent<FromStation>) => {
        listener(event.data);
      });
    },
    onError(listener) {
      worker.addEventListener("error", (event: ErrorEvent) => {
        event.preventDefault();
        listener(
          event.error instanceof Error ? event.error : new Error(event.message || "worker failed"),
        );
      });
      worker.addEventListener("messageerror", () => {
        listener(new Error("station worker message could not be decoded"));
      });
      owned.signal.addEventListener(
        "abort",
        () => {
          listener(new Error("station worker ended"));
        },
        {
          once: true,
        },
      );
    },
    terminate: () => owned.dispose(),
  };
}

export interface StationHandlers {
  frame(bytes: Uint8Array): void;
  volumeCall(record: Uint8Array): void;
  log(level: number, text: string): void;
  turn?(stats: Extract<FromStation, { t: "turn" }>): void;
  /** A Mac opened a session with the server. */
  sessionOpened?(session: ServerSession): void;
  /** A server session ended (records.ts SESSION_CLOSED). */
  sessionClosed?(id: number, reason: number): void;
  /** A client session was lost (records.ts sessionLost). */
  clientLost?(handle: number, reason: number): void;
  /** An ASP Attention from a client session's server. */
  clientAttention?(
    handle: number,
    attention: { code: number; minutes: number; flags: number },
  ): void;
  /** The worker died; nothing more will arrive from it. */
  died(error: Error): void;
}

export interface StationResponse {
  readonly status: number;
  readonly payload: Uint8Array;
}

export interface StationClient {
  /** Loads the module and opens the primary station with `mac`. */
  open(mac: readonly number[], logLevel: number): Promise<void>;
  sendFrame(bytes: Uint8Array): void;
  request(op: number, payload?: Uint8Array): Promise<StationResponse>;
  volumeReply(record: Uint8Array): void;
  setTrace(on: boolean): void;
  /** Opens a secondary peer-proxy station inside the same worker. */
  openPeer?(
    station: string,
    mac: readonly number[],
    logLevel: number,
    onVolumeCall: (record: Uint8Array) => void,
  ): Promise<void>;
  /** Closes a secondary peer-proxy station. */
  closePeer?(station: string): void;
  /** Sends a request to a secondary peer-proxy station. */
  requestStation?(station: string, op: number, payload?: Uint8Array): Promise<StationResponse>;
  /** Replies to a volume call on a secondary peer-proxy station. */
  volumeReplyStation?(station: string, record: Uint8Array): void;
  /** Terminates the worker; pending requests are rejected. Idempotent. */
  close(): Promise<void>;
  readonly alive: boolean;
}

export function createStationClient(
  handlers: StationHandlers,
  transport: () => StationTransport = workerTransport,
): StationClient {
  const thread = transport();
  let alive = true;
  let nextRid = 1;
  const pending = new Map<
    number,
    { resolve: (r: StationResponse) => void; reject: (e: Error) => void }
  >();
  let opened: { resolve: () => void; reject: (e: Error) => void } | null = null;
  const peerOpen = new Map<string, { resolve: () => void; reject: (e: Error) => void }>();
  const peerVolumeCalls = new Map<string, (record: Uint8Array) => void>();

  function fail(error: Error): void {
    if (!alive) return;
    alive = false;
    for (const p of pending.values()) p.reject(error);
    pending.clear();
    opened?.reject(error);
    opened = null;
    for (const p of peerOpen.values()) p.reject(error);
    peerOpen.clear();
    peerVolumeCalls.clear();
    void thread.terminate();
    handlers.died(error);
  }

  thread.onError(fail);
  thread.onMessage((message) => {
    if (!alive) return;
    switch (message.t) {
      case "ready":
        opened?.resolve();
        opened = null;
        return;
      case "failed":
        fail(new Error(message.message));
        return;
      case "peerReady": {
        const p = peerOpen.get(message.station);
        peerOpen.delete(message.station);
        p?.resolve();
        return;
      }
      case "peerFailed": {
        const p = peerOpen.get(message.station);
        peerOpen.delete(message.station);
        peerVolumeCalls.delete(message.station);
        p?.reject(new Error(message.message));
        return;
      }
      case "frame":
        handlers.frame(new Uint8Array(message.bytes));
        return;
      case "volumeCall": {
        const record = new Uint8Array(message.record);
        if (message.station) peerVolumeCalls.get(message.station)?.(record);
        else handlers.volumeCall(record);
        return;
      }
      case "log":
        handlers.log(message.level, message.text);
        return;
      case "turn":
        handlers.turn?.(message);
        return;
      case "sessionOpened":
        if (!message.station) handlers.sessionOpened?.(message.session);
        return;
      case "sessionClosed":
        if (!message.station) handlers.sessionClosed?.(message.id, message.reason);
        return;
      case "clientLost":
        handlers.clientLost?.(message.handle, message.reason);
        return;
      case "clientAttention":
        handlers.clientAttention?.(message.handle, {
          code: message.code,
          minutes: message.minutes,
          flags: message.flags,
        });
        return;
      case "response": {
        const p = pending.get(message.rid);
        pending.delete(message.rid);
        p?.resolve({ status: message.status, payload: new Uint8Array(message.payload) });
        return;
      }
    }
  });

  return {
    get alive() {
      return alive;
    },
    open(mac, logLevel) {
      if (!alive) return Promise.reject(new Error("station worker is gone"));
      return new Promise((resolve, reject) => {
        opened = { resolve, reject };
        thread.post({ t: "open", mac: [...mac], logLevel });
      });
    },
    openPeer(station, mac, logLevel, onVolumeCall) {
      if (!alive) return Promise.reject(new Error("station worker is gone"));
      peerVolumeCalls.set(station, onVolumeCall);
      return new Promise((resolve, reject) => {
        peerOpen.set(station, { resolve, reject });
        thread.post({ t: "openPeer", station, mac: [...mac], logLevel });
      });
    },
    closePeer(station) {
      peerVolumeCalls.delete(station);
      const pendingOpen = peerOpen.get(station);
      if (pendingOpen) {
        peerOpen.delete(station);
        pendingOpen.reject(new Error("peer station closed"));
      }
      if (alive) thread.post({ t: "closePeer", station });
    },
    sendFrame(bytes) {
      if (!alive) return;
      const buffer = ownBuffer(bytes);
      thread.post({ t: "frame", bytes: buffer }, [buffer]);
    },
    request(op, payload = new Uint8Array(0)) {
      if (!alive) return Promise.reject(new Error("station worker is gone"));
      const rid = nextRid++;
      const buffer = ownBuffer(payload);
      return new Promise((resolve, reject) => {
        pending.set(rid, { resolve, reject });
        thread.post({ t: "request", rid, op, payload: buffer }, [buffer]);
      });
    },
    requestStation(station, op, payload = new Uint8Array(0)) {
      if (!alive) return Promise.reject(new Error("station worker is gone"));
      const rid = nextRid++;
      const buffer = ownBuffer(payload);
      return new Promise((resolve, reject) => {
        pending.set(rid, { resolve, reject });
        thread.post({ t: "request", station, rid, op, payload: buffer }, [buffer]);
      });
    },
    volumeReply(record) {
      if (!alive) return;
      const buffer = ownBuffer(record);
      thread.post({ t: "volumeReply", record: buffer }, [buffer]);
    },
    volumeReplyStation(station, record) {
      if (!alive) return;
      const buffer = ownBuffer(record);
      thread.post({ t: "volumeReply", station, record: buffer }, [buffer]);
    },
    setTrace(on) {
      if (alive) thread.post({ t: "debug", on });
    },
    async close() {
      if (!alive) return;
      alive = false;
      const error = new Error("station closed");
      for (const p of pending.values()) p.reject(error);
      pending.clear();
      opened?.reject(error);
      opened = null;
      for (const p of peerOpen.values()) p.reject(error);
      peerOpen.clear();
      peerVolumeCalls.clear();
      await thread.terminate();
    },
  };
}
