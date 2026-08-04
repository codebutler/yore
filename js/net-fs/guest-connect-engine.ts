// guest-connect-engine.ts — the PURE guest-connect engine (no lobby/DOM
// imports, headless bun-testable). Live wiring lives in guest-connect.ts.
//
// Cross-pc guest TCP streams + remote VM-name resolution
// over the net-fs Trystero room (plan L7 client half + L8 serving half).
//
// The wire protocol (one targeted `nfsGc` action, JSON messages, base64
// stream bytes) is specified in protocol.ts. This module has two layers:
//
//   • createGuestConnectEngine(deps) — the PURE engine: message handling,
//     stream registry, chunking, open/resolve correlation. All I/O is
//     injected (send / serveConnect / resolveLocalVmName / pubkeyOf), so bun
//     tests wire two engines back-to-back in-process (guest-connect.test.ts).
//   • the live singleton — wired to the lobby actions; the serving half
//     dynamic-imports js/vnet/lan-inbound.ts (policy + validate + originate)
//     to avoid a static net-fs → vnet/index cycle.
//
// Backpressure is best-effort: chunks are pushed as fast as the source reads,
// relying on Trystero's own chunking/ordering; the receive side enqueues into
// a ReadableStream whose consumer paces the splice.

import {
  GC_OPEN,
  GC_OPEN_RESP,
  GC_DATA,
  GC_CLOSE,
  GC_RESOLVE,
  GC_RESOLVE_RESP,
  GC_PING,
  GC_PING_RESP,
  GC_CHUNK,
  GC_RESOLVE_TTL_MS,
  PROTOCOL_VERSION,
  REQ_TIMEOUT_MS,
  newReqId,
} from "./protocol.ts";

/** A bidirectional byte stream, same duplex shape as vnet's TcpConn. */
export interface GcDuplex {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
}

export interface GcOpenRequest {
  destAddr: string;
  destPort: number;
  /** The originating guest's address/port (informational; the server
   *  re-validates it against the requester's key and substitutes on mismatch). */
  srcAddr?: string;
  srcPort?: number;
}

// ── base64 helpers (chunk-safe) ─────────────────────────────────────────────

export function bytesToB64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

export function b64ToBytes(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// ── The engine ──────────────────────────────────────────────────────────────

/** Opaque peer target — a Trystero peerId (or the SELF sentinel downstream). */
export type GcTarget = unknown;

export interface GuestConnectDeps {
  /** Send one protocol message to a peer (the lobby's sendGc). */
  send(msg: Record<string, unknown>, target: GcTarget): void;
  /** The requester's verified pubkey for an inbound message, or null. */
  pubkeyOf(peerId: string): string | null;
  /** Serving half: validate + policy + connect INTO the local guest. */
  serveConnect(requesterPubkey: string, open: GcOpenRequest): Promise<GcDuplex>;
  /** Serving half of resolveName: local VM label → learned guest address. */
  resolveLocalVmName(vmLabel: string): Promise<string | null>;
  now?: () => number;
  openTimeoutMs?: number;
}

interface StreamRec {
  peerKey: string; // `${peerScope}|${id}` map key owner (for close bookkeeping)
  target: GcTarget;
  id: string;
  enqueue: (bytes: Uint8Array) => void;
  closeReadable: () => void;
  abortWrites: () => void;
}

interface PendingOpen {
  resolve: (d: GcDuplex) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  makeDuplex: () => GcDuplex;
}

interface PendingResolve {
  resolve: (addr: string | null) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingPing {
  /** Settle the ping: RTT on ok (computed internally — closes over its
   *  start), null on cancel/teardown. */
  settle: (ok: boolean) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface GuestConnectEngine {
  /** Feed one inbound `nfsGc` message. peerId scopes stream ids per peer. */
  handleMessage(payload: unknown, peerId: string): void;
  /** Open a byte stream to a guest behind `target` (L7 client half). */
  open(target: GcTarget, peerScope: string, req: GcOpenRequest): Promise<GcDuplex>;
  /** Resolve a VM label on the peer that owns `target` (30s-TTL cached). */
  resolveName(target: GcTarget, peerScope: string, vmLabel: string): Promise<string | null>;
  /** App-level echo to `target`: resolves the round-trip ms, or null on
   *  timeout (an older peer ignores unknown GC kinds, which reads as loss). */
  ping(target: GcTarget, peerScope: string, timeoutMs?: number): Promise<number | null>;
  /** Tear down every stream + pending request (lobby stop). */
  closeAll(): void;
}

export function createGuestConnectEngine(deps: GuestConnectDeps): GuestConnectEngine {
  const now = deps.now ?? Date.now;
  const openTimeout = deps.openTimeoutMs ?? REQ_TIMEOUT_MS;
  // `${peerScope}|${id}` → live stream (both directions; ids are opener-chosen
  // 8-hex randoms, so cross-direction collision within one peer pair is
  // negligible — and open() regenerates on a local collision).
  const streams = new Map<string, StreamRec>();
  const pendingOpens = new Map<string, PendingOpen>();
  const pendingResolves = new Map<string, PendingResolve>();
  const pendingPings = new Map<string, PendingPing>();
  // RTT clock: monotonic when available; deps.now only drives the resolve
  // cache TTL and stays test-injectable independently.
  const rttNow = typeof performance !== "undefined" ? () => performance.now() : () => Date.now();
  // `${peerScope}|${label}` → { addr, expiresAt } (GC_RESOLVE_TTL_MS).
  const resolveCache = new Map<string, { addr: string | null; expiresAt: number }>();

  function sendMsg(target: GcTarget, msg: Record<string, unknown>) {
    try {
      deps.send({ v: PROTOCOL_VERSION, ...msg }, target);
    } catch {
      /* peer gone — the stream will time out / close */
    }
  }

  /** Build the local duplex for a stream and register it. */
  function makeStream(peerScope: string, target: GcTarget, id: string): GcDuplex {
    const key = `${peerScope}|${id}`;
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let readableClosed = false;
    let writesClosed = false;
    const rec: StreamRec = {
      peerKey: key,
      target,
      id,
      enqueue(bytes) {
        if (readableClosed) return;
        try {
          controller.enqueue(bytes);
        } catch {
          readableClosed = true;
        }
      },
      closeReadable() {
        if (readableClosed) return;
        readableClosed = true;
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      },
      abortWrites() {
        writesClosed = true;
      },
    };
    const readable = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
      cancel() {
        drop(key, /*notifyPeer*/ true);
      },
    });
    const writable = new WritableStream<Uint8Array>({
      write(chunk) {
        if (writesClosed) return;
        const u8 = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk as ArrayBuffer);
        for (let i = 0; i < u8.length; i += GC_CHUNK) {
          sendMsg(target, { t: GC_DATA, id, b64: bytesToB64(u8.subarray(i, i + GC_CHUNK)) });
        }
      },
      close() {
        drop(key, /*notifyPeer*/ true);
      },
      abort() {
        drop(key, /*notifyPeer*/ true, "aborted");
      },
    });
    streams.set(key, rec);
    return { readable, writable };
  }

  function drop(key: string, notifyPeer: boolean, error?: string) {
    const rec = streams.get(key);
    if (!rec) return;
    streams.delete(key);
    rec.closeReadable();
    rec.abortWrites();
    if (notifyPeer) {
      const msg: Record<string, unknown> = { t: GC_CLOSE, id: rec.id };
      if (error) msg.error = error;
      sendMsg(rec.target, msg);
    }
  }

  /** Serving half: wire an accepted guest duplex to the wire. */
  function spliceServed(peerScope: string, target: GcTarget, id: string, guest: GcDuplex) {
    const local = makeStream(peerScope, target, id);
    // wire → guest
    void local.readable.pipeTo(guest.writable).catch(() => {});
    // guest → wire
    void guest.readable.pipeTo(local.writable).catch(() => {});
  }

  return {
    handleMessage(payload, peerId) {
      if (!payload || typeof payload !== "object") return;
      const m = payload as {
        v?: unknown;
        t?: unknown;
        id?: unknown;
        b64?: unknown;
        ok?: unknown;
        error?: unknown;
        addr?: unknown;
        vmLabel?: unknown;
        destAddr?: unknown;
        destPort?: unknown;
        srcAddr?: unknown;
        srcPort?: unknown;
      };
      if (m.v !== PROTOCOL_VERSION || typeof m.id !== "string") return;
      const id = m.id;
      const key = `${peerId}|${id}`;

      switch (m.t) {
        case GC_OPEN: {
          const pubkey = deps.pubkeyOf(peerId);
          if (!pubkey || typeof m.destAddr !== "string" || typeof m.destPort !== "number") {
            sendMsg(peerId, { t: GC_OPEN_RESP, id, ok: false, error: "EINVAL" });
            return;
          }
          const req: GcOpenRequest = { destAddr: m.destAddr, destPort: m.destPort };
          if (typeof m.srcAddr === "string") req.srcAddr = m.srcAddr;
          if (typeof m.srcPort === "number") req.srcPort = m.srcPort;
          void deps
            .serveConnect(pubkey, req)
            .then((guest) => {
              sendMsg(peerId, { t: GC_OPEN_RESP, id, ok: true });
              spliceServed(peerId, peerId, id, guest);
            })
            .catch((e: unknown) => {
              const code = e instanceof Error && e.message ? e.message : "ECONNREFUSED";
              sendMsg(peerId, { t: GC_OPEN_RESP, id, ok: false, error: code });
            });
          return;
        }
        case GC_OPEN_RESP: {
          const pend = pendingOpens.get(key);
          if (!pend) return;
          pendingOpens.delete(key);
          clearTimeout(pend.timer);
          if (m.ok === true) pend.resolve(pend.makeDuplex());
          else pend.reject(new Error(typeof m.error === "string" ? m.error : "ECONNREFUSED"));
          return;
        }
        case GC_DATA: {
          const rec = streams.get(key);
          if (!rec || typeof m.b64 !== "string") return;
          try {
            rec.enqueue(b64ToBytes(m.b64));
          } catch {
            drop(key, true, "EBADDATA");
          }
          return;
        }
        case GC_CLOSE: {
          // A close for a still-pending open is a refusal.
          const pend = pendingOpens.get(key);
          if (pend) {
            pendingOpens.delete(key);
            clearTimeout(pend.timer);
            pend.reject(new Error(typeof m.error === "string" ? m.error : "ECONNRESET"));
            return;
          }
          drop(key, /*notifyPeer*/ false);
          return;
        }
        case GC_RESOLVE: {
          if (typeof m.vmLabel !== "string") return;
          void deps
            .resolveLocalVmName(m.vmLabel)
            .then((addr) => sendMsg(peerId, { t: GC_RESOLVE_RESP, id, addr: addr ?? null }))
            .catch(() => sendMsg(peerId, { t: GC_RESOLVE_RESP, id, addr: null }));
          return;
        }
        case GC_RESOLVE_RESP: {
          const pend = pendingResolves.get(key);
          if (!pend) return;
          pendingResolves.delete(key);
          clearTimeout(pend.timer);
          pend.resolve(typeof m.addr === "string" ? m.addr : null);
          return;
        }
        case GC_PING: {
          // Echo unconditionally: presence is already broadcast via lobby
          // hellos, so answering reveals nothing a roster peer can't see.
          sendMsg(peerId, { t: GC_PING_RESP, id });
          return;
        }
        case GC_PING_RESP: {
          const pend = pendingPings.get(key);
          if (!pend) return;
          pendingPings.delete(key);
          clearTimeout(pend.timer);
          pend.settle(true);
          return;
        }
      }
    },

    open(target, peerScope, req) {
      let id = newReqId();
      while (streams.has(`${peerScope}|${id}`) || pendingOpens.has(`${peerScope}|${id}`)) {
        id = newReqId();
      }
      const key = `${peerScope}|${id}`;
      return new Promise<GcDuplex>((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingOpens.delete(key);
          reject(new Error("ETIMEDOUT"));
        }, openTimeout);
        pendingOpens.set(key, {
          resolve,
          reject,
          timer,
          makeDuplex: () => makeStream(peerScope, target, id),
        });
        sendMsg(target, { t: GC_OPEN, id, ...req });
      });
    },

    resolveName(target, peerScope, vmLabel) {
      const cacheKey = `${peerScope}|${vmLabel.toLowerCase()}`;
      const hit = resolveCache.get(cacheKey);
      if (hit && hit.expiresAt > now()) return Promise.resolve(hit.addr);
      const id = newReqId();
      const key = `${peerScope}|${id}`;
      return new Promise<string | null>((resolve) => {
        const timer = setTimeout(() => {
          pendingResolves.delete(key);
          resolve(null); // timeout/offline → NXDOMAIN semantics upstream
        }, openTimeout);
        pendingResolves.set(key, {
          resolve: (addr) => {
            resolveCache.set(cacheKey, { addr, expiresAt: now() + GC_RESOLVE_TTL_MS });
            resolve(addr);
          },
          timer,
        });
        sendMsg(target, { t: GC_RESOLVE, id, vmLabel });
      });
    },

    ping(target, peerScope, timeoutMs) {
      const id = newReqId();
      const key = `${peerScope}|${id}`;
      const started = rttNow();
      return new Promise<number | null>((resolve) => {
        const timer = setTimeout(() => {
          pendingPings.delete(key);
          resolve(null); // timeout/offline → packet loss upstream
        }, timeoutMs ?? openTimeout);
        pendingPings.set(key, {
          settle: (ok) => resolve(ok ? rttNow() - started : null),
          timer,
        });
        sendMsg(target, { t: GC_PING, id });
      });
    },

    closeAll() {
      for (const key of Array.from(streams.keys())) drop(key, /*notifyPeer*/ false);
      for (const [key, pend] of pendingOpens) {
        clearTimeout(pend.timer);
        pend.reject(new Error("ECANCELLED"));
        pendingOpens.delete(key);
      }
      for (const [key, pend] of pendingResolves) {
        clearTimeout(pend.timer);
        pend.resolve(null);
        pendingResolves.delete(key);
      }
      for (const [key, pend] of pendingPings) {
        clearTimeout(pend.timer);
        pend.settle(false);
        pendingPings.delete(key);
      }
      resolveCache.clear();
    },
  };
}
