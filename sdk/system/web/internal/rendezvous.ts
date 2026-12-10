// rendezvous.ts — Hyperswarm-style pubkey rendezvous for net-web (M8.3).
//
// Each serving host joins a deterministic per-pubkey Trystero room whose topic
// is a truncated SHA-256 of its 64-hex pubkey. Clients dialing a pubkey join
// the same room, verify the host's signed hello (proving control of the pubkey
// bound to its transport peerId), and exchange webReq/webResp directly — no
// shared lobby required.

import { bytesToHex } from "../../../std/hex.ts";
import { signSystem, verifySystem } from "../../identity/internal/system-signature.ts";
import { noteActivity } from "../../yorenet.ts";
import { getTrystero, SELF } from "../../yorenet/internal/fabric.ts";
import {
  ACT_HELLO,
  ACT_REQ,
  ACT_RESP,
  APP_ID,
  PROTOCOL_VERSION,
  type WebReqPayload,
  type WebRespPayload,
} from "../protocol.ts";
import type { NetWebActions, PeerTarget } from "./lobby.ts";

export const RENDEZVOUS_HELLO_TAG = "yore-netweb-rv-v1" as const;
export const RENDEZVOUS_HELLO_MAX_AGE_MS = 3 * 60_000;
export const RENDEZVOUS_DIAL_TIMEOUT_MS = 4_000;
export const RENDEZVOUS_IDLE_EVICT_MS = 2 * 60_000;
export const RENDEZVOUS_MAX_DIALED_ROOMS = 16;

const PUBKEY_RE = /^[0-9a-f]{64}$/;
const SIG_RE = /^[0-9a-f]{128}$/;
const enc = new TextEncoder();

export interface RendezvousHelloBody {
  v: number;
  pubkey: string;
  peerId: string;
  ts: number;
}

export interface SignedRendezvousHello extends RendezvousHelloBody {
  sig: string;
}

export type RendezvousTag = `yore-${string}-v${number}`;

export interface RendezvousCrypto {
  sign(pubkey: string, tag: RendezvousTag, fields: readonly (string | number)[]): Promise<string>;
  verify(
    pubkey: string,
    tag: RendezvousTag,
    fields: readonly (string | number)[],
    sig: string,
  ): Promise<boolean>;
}

const DEFAULT_CRYPTO: RendezvousCrypto = {
  sign: (pubkey, tag, fields) => signSystem(pubkey, tag, [...fields]),
  verify: (pubkey, tag, fields, sig) => verifySystem(pubkey, tag, [...fields], sig),
};

/**
 * Deterministic, opaque Trystero room topic for a 64-hex pubkey:
 * `"rv-" + sha256("yore-netweb-rv-v1:" + pubkey).slice(0, 32)`.
 */
export async function rendezvousTopic(pubkey: string): Promise<string> {
  const key = (pubkey || "").trim().toLowerCase();
  if (!PUBKEY_RE.test(key)) {
    throw new Error(`rendezvous: invalid 64-hex pubkey ${JSON.stringify(pubkey)}`);
  }
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", enc.encode(`${RENDEZVOUS_HELLO_TAG}:${key}`)),
  );
  return `rv-${bytesToHex(digest).slice(0, 32)}`;
}

export function rendezvousHelloFields(body: RendezvousHelloBody): [number, string, string, number] {
  return [body.v, body.pubkey, body.peerId, body.ts];
}

export async function signRendezvousHello(
  body: RendezvousHelloBody,
  cryptoImpl: RendezvousCrypto = DEFAULT_CRYPTO,
): Promise<SignedRendezvousHello> {
  const sig = await cryptoImpl.sign(body.pubkey, RENDEZVOUS_HELLO_TAG, rendezvousHelloFields(body));
  return { ...body, sig };
}

export async function verifyRendezvousHello(
  payload: unknown,
  transportPeerId: string,
  expectedPubkey: string,
  seen: Map<string, number>,
  now = Date.now(),
  cryptoImpl: RendezvousCrypto = DEFAULT_CRYPTO,
): Promise<SignedRendezvousHello | null> {
  const cutoff = now - RENDEZVOUS_HELLO_MAX_AGE_MS;
  for (const [pid, ts] of seen) if (ts < cutoff) seen.delete(pid);

  if (!payload || typeof payload !== "object") return null;
  const p = payload as Partial<SignedRendezvousHello>;
  if (p.v !== PROTOCOL_VERSION) return null;
  if (typeof p.pubkey !== "string" || p.pubkey.toLowerCase() !== expectedPubkey.toLowerCase()) {
    return null;
  }
  if (typeof p.peerId !== "string" || p.peerId !== transportPeerId) return null;
  if (typeof p.ts !== "number" || !Number.isSafeInteger(p.ts)) return null;
  if (typeof p.sig !== "string" || !SIG_RE.test(p.sig)) return null;
  if (Math.abs(now - p.ts) > RENDEZVOUS_HELLO_MAX_AGE_MS) return null;
  if (p.ts <= (seen.get(transportPeerId) ?? -Infinity)) return null;

  const body: RendezvousHelloBody = {
    v: p.v,
    pubkey: p.pubkey.toLowerCase(),
    peerId: p.peerId,
    ts: p.ts,
  };
  const valid = await cryptoImpl.verify(
    body.pubkey,
    RENDEZVOUS_HELLO_TAG,
    rendezvousHelloFields(body),
    p.sig,
  );
  if (!valid) return null;
  if (p.ts <= (seen.get(transportPeerId) ?? -Infinity)) return null;
  seen.set(transportPeerId, p.ts);
  return { ...body, sig: p.sig };
}

export interface RendezvousRoom {
  makeAction<T>(
    name: string,
  ): [
    (payload: T, target?: PeerTarget) => unknown,
    (fn: (payload: T, peerId: string | typeof SELF) => unknown) => void,
  ];
  onPeerJoin(fn: (peerId: string) => void): void;
  onPeerLeave(fn: (peerId: string) => void): void;
  leave(): void;
}

export interface RendezvousTransport {
  readonly selfId: string;
  joinRoom(config: { appId: string }, topic: string): RendezvousRoom;
}

export interface RendezvousDeps {
  getTransport: () => RendezvousTransport | null;
  crypto?: RendezvousCrypto;
  now?: () => number;
  maxDialedRooms?: number;
  idleEvictMs?: number;
  defaultTimeoutMs?: number;
}

export interface VerifiedRendezvousTarget {
  peerId: string;
  actions: NetWebActions;
}

interface DialedRoomState {
  pubkey: string;
  room: RendezvousRoom;
  actions: NetWebActions;
  sendHello: (payload: unknown, target?: PeerTarget) => unknown;
  verifiedPeerId: string | null;
  seen: Map<string, number>;
  peerEpochs: Map<string, number>;
  lastUsed: number;
  waiters: Set<(target: VerifiedRendezvousTarget | null) => void>;
  idleTimer: ReturnType<typeof setTimeout> | null;
  closed: boolean;
}

function wrapActivity<T>(fn: (payload: T, target?: PeerTarget) => unknown) {
  return (payload: T, target?: PeerTarget) => {
    noteActivity("tx");
    return fn(payload, target);
  };
}

/**
 * Self-contained pubkey rendezvous manager (host listener + bounded client
 * dialer). Instantiable in tests with an in-memory Trystero transport.
 */
export function createRendezvousManager(deps: RendezvousDeps) {
  const cryptoImpl = deps.crypto ?? DEFAULT_CRYPTO;
  const nowFn = deps.now ?? (() => Date.now());
  const maxDialed = deps.maxDialedRooms ?? RENDEZVOUS_MAX_DIALED_ROOMS;
  const idleEvictMs = deps.idleEvictMs ?? RENDEZVOUS_IDLE_EVICT_MS;
  const defaultTimeoutMs = deps.defaultTimeoutMs ?? RENDEZVOUS_DIAL_TIMEOUT_MS;

  let hostRoom: RendezvousRoom | null = null;
  let hostPubkey: string | null = null;

  const dialed = new Map<string, DialedRoomState>();
  const responseListeners = new Set<(payload: unknown) => void>();

  function emitResponse(payload: unknown): void {
    for (const fn of responseListeners) fn(payload);
  }

  function closeDialed(pubkey: string): void {
    const entry = dialed.get(pubkey);
    if (!entry) return;
    dialed.delete(pubkey);
    entry.closed = true;
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
    for (const waiter of entry.waiters) waiter(null);
    entry.waiters.clear();
    try {
      entry.room.leave();
    } catch {
      /* ignore */
    }
  }

  function touchDialed(entry: DialedRoomState): void {
    entry.lastUsed = nowFn();
    // Refresh insertion order for LRU eviction.
    if (dialed.has(entry.pubkey)) {
      dialed.delete(entry.pubkey);
      dialed.set(entry.pubkey, entry);
    }
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    if (idleEvictMs > 0) {
      entry.idleTimer = setTimeout(() => {
        if (!entry.closed && entry.waiters.size === 0) {
          closeDialed(entry.pubkey);
        }
      }, idleEvictMs);
    }
  }

  function evictIfFull(): void {
    while (dialed.size >= maxDialed) {
      const oldest = dialed.keys().next().value;
      if (oldest === undefined) break;
      closeDialed(oldest);
    }
  }

  async function startHost(
    pubkey: string,
    onRequest: (
      payload: WebReqPayload | null | undefined,
      peerId: string | typeof SELF,
      actions: NetWebActions,
    ) => unknown,
  ): Promise<void> {
    const key = pubkey.trim().toLowerCase();
    if (!PUBKEY_RE.test(key)) return;
    if (hostRoom && hostPubkey === key) return;
    stopHost();

    const transport = deps.getTransport();
    if (!transport) return;
    const topic = await rendezvousTopic(key);
    const joined = transport.joinRoom({ appId: APP_ID }, topic);
    hostRoom = joined;
    hostPubkey = key;

    const [sendReq, recvReq] = joined.makeAction<WebReqPayload>(ACT_REQ);
    const [sendResp, recvResp] = joined.makeAction<WebRespPayload>(ACT_RESP);
    const [sendHello, recvHello] = joined.makeAction<unknown>(ACT_HELLO);

    const actions: NetWebActions = {
      sendReq: wrapActivity(sendReq),
      recvReq,
      sendResp: wrapActivity(sendResp),
      recvResp,
    };

    const announceTo = async (peerId?: string) => {
      if (hostRoom !== joined) return;
      try {
        const hello = await signRendezvousHello(
          {
            v: PROTOCOL_VERSION,
            pubkey: key,
            peerId: transport.selfId,
            ts: nowFn(),
          },
          cryptoImpl,
        );
        if (hostRoom !== joined) return;
        sendHello(hello, peerId);
      } catch {
        /* identity or room unavailable */
      }
    };

    recvReq((payload, peerId) => {
      noteActivity("rx");
      void onRequest(payload, peerId, actions);
    });

    // Respond to client hello probes as well as initial peer join so late
    // subscribers always receive a fresh signed proof.
    recvHello((_payload, peerId) => {
      if (typeof peerId === "string") {
        void announceTo(peerId);
      }
    });

    joined.onPeerJoin((peerId) => {
      void announceTo(peerId);
    });
  }

  function stopHost(): void {
    if (hostRoom) {
      try {
        hostRoom.leave();
      } catch {
        /* ignore */
      }
    }
    hostRoom = null;
    hostPubkey = null;
  }

  function getVerifiedPeer(pubkey: string): VerifiedRendezvousTarget | null {
    const key = (pubkey || "").trim().toLowerCase();
    const entry = dialed.get(key);
    if (!entry || entry.closed || !entry.verifiedPeerId) return null;
    touchDialed(entry);
    return { peerId: entry.verifiedPeerId, actions: entry.actions };
  }

  async function dial(
    pubkey: string,
    opts: { timeoutMs?: number } = {},
  ): Promise<VerifiedRendezvousTarget | null> {
    const key = (pubkey || "").trim().toLowerCase();
    if (!PUBKEY_RE.test(key)) return null;

    const existing = dialed.get(key);
    if (existing && !existing.closed && existing.verifiedPeerId) {
      touchDialed(existing);
      return { peerId: existing.verifiedPeerId, actions: existing.actions };
    }

    const transport = deps.getTransport();
    if (!transport) return null;

    let entry = existing && !existing.closed ? existing : null;
    if (!entry) {
      evictIfFull();
      const topic = await rendezvousTopic(key);
      // Re-check after async hash in case a concurrent caller already opened it.
      const raced = dialed.get(key);
      if (raced && !raced.closed) {
        entry = raced;
      } else {
        const joined = transport.joinRoom({ appId: APP_ID }, topic);
        const [sendReq, recvReq] = joined.makeAction<WebReqPayload>(ACT_REQ);
        const [sendResp, recvResp] = joined.makeAction<WebRespPayload>(ACT_RESP);
        const [sendHello, recvHello] = joined.makeAction<unknown>(ACT_HELLO);

        const actions: NetWebActions = {
          sendReq: wrapActivity(sendReq),
          recvReq,
          sendResp: wrapActivity(sendResp),
          recvResp,
        };

        const state: DialedRoomState = {
          pubkey: key,
          room: joined,
          actions,
          sendHello,
          verifiedPeerId: null,
          seen: new Map(),
          peerEpochs: new Map(),
          lastUsed: nowFn(),
          waiters: new Set(),
          idleTimer: null,
          closed: false,
        };
        dialed.set(key, state);
        entry = state;

        recvResp((payload) => {
          noteActivity("rx");
          emitResponse(payload);
        });

        recvHello((payload, peerId) => {
          if (typeof peerId !== "string" || state.closed) return;
          noteActivity("rx");
          const epoch = state.peerEpochs.get(peerId) ?? 0;
          void verifyRendezvousHello(payload, peerId, key, state.seen, nowFn(), cryptoImpl).then(
            (verified) => {
              if (!verified || state.closed) return;
              if ((state.peerEpochs.get(peerId) ?? 0) !== epoch) return;
              state.verifiedPeerId = peerId;
              touchDialed(state);
              const resolved: VerifiedRendezvousTarget = { peerId, actions: state.actions };
              for (const waiter of state.waiters) waiter(resolved);
              state.waiters.clear();
            },
          );
        });

        joined.onPeerJoin((peerId) => {
          if (state.closed) return;
          // Poke the host to emit a fresh signed hello.
          try {
            state.sendHello({ v: PROTOCOL_VERSION, probe: true }, peerId);
          } catch {
            /* ignore */
          }
        });

        joined.onPeerLeave((peerId) => {
          state.peerEpochs.set(peerId, (state.peerEpochs.get(peerId) ?? 0) + 1);
          if (state.verifiedPeerId === peerId) {
            state.verifiedPeerId = null;
          }
        });
      }
    }

    touchDialed(entry);
    if (entry.verifiedPeerId) {
      return { peerId: entry.verifiedPeerId, actions: entry.actions };
    }

    const timeoutMs = opts.timeoutMs ?? defaultTimeoutMs;
    const activeEntry = entry;
    return new Promise<VerifiedRendezvousTarget | null>((resolve) => {
      let settled = false;
      const done = (result: VerifiedRendezvousTarget | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        activeEntry.waiters.delete(done);
        resolve(result);
      };
      const timer = setTimeout(() => {
        done(null);
      }, timeoutMs);
      activeEntry.waiters.add(done);
    });
  }

  function onResponse(fn: (payload: unknown) => void): () => void {
    responseListeners.add(fn);
    return () => {
      responseListeners.delete(fn);
    };
  }

  function stopClients(): void {
    for (const key of Array.from(dialed.keys())) {
      closeDialed(key);
    }
  }

  function stopAll(): void {
    stopHost();
    stopClients();
  }

  function dialedCount(): number {
    return dialed.size;
  }

  return {
    startHost,
    stopHost,
    getVerifiedPeer,
    dial,
    onResponse,
    stopClients,
    stopAll,
    dialedCount,
  };
}

// ── Default live singleton backed by YoreNet Trystero ─────────────────────

const liveManager = createRendezvousManager({
  getTransport() {
    try {
      return getTrystero() as unknown as RendezvousTransport;
    } catch {
      return null;
    }
  },
});

export function startHostRendezvous(
  pubkey: string,
  onRequest: (
    payload: WebReqPayload | null | undefined,
    peerId: string | typeof SELF,
    actions: NetWebActions,
  ) => unknown,
): Promise<void> {
  return liveManager.startHost(pubkey, onRequest);
}

export function stopHostRendezvous(): void {
  liveManager.stopHost();
}

export function getVerifiedRendezvousPeer(pubkey: string): VerifiedRendezvousTarget | null {
  return liveManager.getVerifiedPeer(pubkey);
}

export function dialRendezvous(
  pubkey: string,
  opts?: { timeoutMs?: number },
): Promise<VerifiedRendezvousTarget | null> {
  return liveManager.dial(pubkey, opts);
}

export function onRendezvousResponse(fn: (payload: unknown) => void): () => void {
  return liveManager.onResponse(fn);
}

export function stopRendezvousClients(): void {
  liveManager.stopClients();
}
