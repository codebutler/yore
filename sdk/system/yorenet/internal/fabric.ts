// The YoreNet fabric's implementation (sdk/system/yorenet.ts is its public
// face; programs join rooms through sdk/net/rooms.ts, never Trystero).
// System-wide YoreNet service — the peer-to-peer FABRIC only. Owns the
// Trystero singleton, the WebRTC/relay capability probes, the instrumented
// joinRoom (TURN injection, TX/RX counters, peer tracking), the SELF
// loopback, and the connect sequence.
//
// This module has NO UI. Its chrome lives alongside it and subscribes to the
// bus signals published here (issue #843):
//   - shell/tray/yorenet.ts          — tray icon + connect/fail toasts (always
//                                   loaded; owns initNetwork()).
//   - shell/tray/yorenet-status.ts — the YoreNet Status window (loaded lazily
//                                   the first time the user opens it).
// Keeping the split honest matters beyond tidiness: e2e.yml's `guest` paths
// filter watches js/network/** because the guest-services suite rides the
// fabric, so a chrome-only edit should not have to sit in that module.
//
// Any app that wants the network awaits ensureOnline(). If we're offline the
// connect sequence (WebRTC probe → relay probe) runs and narrates itself via
// TOPIC_NETWORK_PROGRESS; the tray turns that into a progress toast, no window
// required. Once online, all pending ensureOnline() calls resolve and apps can
// call getTrystero() to access the shared module for joinRoom().
//
// State transitions fire networkState subscribers so apps can react to
// disconnects (Buzz signs off, Paint share leaves the board).
//
// Modeled on screensaver-orchestrator.js: singleton service initialized
// once from main.js, exports a small public API, manages its own state.

import { property as busProperty, emit as busEmit } from "../../bus.ts";
import type { JsonValue } from "../../../std/json-value.ts";
import type { Program } from "../../program/internal/program.ts";
import * as trystero from "../../../../vendor/trystero/trystero.mjs";
import { probeWebRtcConnectivity } from "../../../platform/network-probe.ts";
import { networkHost } from "../../../platform/network-host.ts";
import { readLocalStorage } from "../../../platform/storage.ts";
import { getTurnServer } from "../../yorenet-turn.ts";
import { relayConfigFor, YORENET_RELAYS } from "./relays.ts";
import { probeRelayDelivery, type RelayProbeResult } from "./relay-probe.ts";

// ── State ───────────────────────────────────────────────────────────────

// Connection state lives on the bus as a property. Subscribers use
// stateProp.on((next, prev) => …) and call stateProp.get() to read.
// Local code in this module keeps a `state` mirror so existing comparison
// sites (`if (state === 'online')`) read naturally — the mirror is kept
// in lockstep by setState.
/** Where YoreNet's connection is: offline, connecting, or online. */
export type NetworkState = "offline" | "connecting" | "online";

/** The bus topic `networkState` changes on. */
export const TOPIC_NETWORK_STATE = "yore.network.state";

/**
 * Whether the desktop is on YoreNet: "offline", "connecting" or "online".
 *
 * @example
 * ```wren
 * import "system/yorenet" for YoreNet
 * System.print(["offline", "connecting", "online"].contains(YoreNet.networkState)) //> true
 * YoreNet.onNetworkStateChange {|e| System.print("%(e.previous) → %(e.value)") }
 * ```
 */
export const networkState = busProperty<NetworkState>(TOPIC_NETWORK_STATE, "offline");
const stateProp = networkState; // local alias — keeps the diff small below
let state = stateProp.get();

// Aggregate per-tick stats (peer count, room count, TX/RX message
// counters) published on the bus so any module can observe without
// having to ping the network module directly.
/** How much of YoreNet the desktop is using: peers, rooms, and traffic. */
export interface PeerStats {
  /** Peers connected, each counted once however many rooms it shares. */
  readonly peerCount: number;
  /** Rooms joined. */
  readonly roomCount: number;
  /** Bytes sent (approximate: the size of what programs handed over). */
  readonly txBytes: number;
  /** Bytes received (approximate). */
  readonly rxBytes: number;
  /** Messages sent. */
  readonly txMsgs: number;
  /** Messages received. */
  readonly rxMsgs: number;
}

/** The bus topic `peerStats` changes on. */
export const TOPIC_NETWORK_PEER_STATS = "yore.network.peer-stats";

/**
 * How much of YoreNet the desktop is using: peers, rooms and traffic, kept current.
 *
 * @example
 * ```wren
 * import "system/yorenet" for YoreNet
 * System.print(YoreNet.peerStats.roomCount >= 0) //> true
 * ```
 */
export const peerStats = busProperty<PeerStats>(TOPIC_NETWORK_PEER_STATS, {
  peerCount: 0,
  roomCount: 0,
  txBytes: 0,
  rxBytes: 0,
  txMsgs: 0,
  rxMsgs: 0,
});

/** Why the last attempt to come online failed. */
export interface ConnectError {
  /** What went wrong, in words for the user. */
  message: string;
  /** A stable code: "webrtc-blocked", "relays-unreachable", "cancelled". */
  code: string;
}

// Connect-sequence narration. The chrome (tray toast, Status window) renders
// these; the fabric never touches a widget. `frac` is null for a text-only
// update.
/** The bus topic the connect sequence narrates itself on (a NetworkProgress). */
export const TOPIC_NETWORK_PROGRESS = "yore.network.progress";
/** One step of coming online, as the tray's toast shows it. */
export interface NetworkProgress {
  /** What is happening ("Reaching relays (2/5)…"). */
  text: string;
  /** How far along, from 0 to 1 (null: no bar). */
  frac: number | null;
}

// Data moved on a wrapped action — the tray flashes its modem glyph. Throttled
// at the source (see noteActivity) so a broadcast storm can't strobe.
/** The bus topic YoreNet traffic flashes on (the tray's modem glyph). */
export const TOPIC_NETWORK_ACTIVITY = "yore.network.activity";

let lastError: ConnectError | null = null;
let connectPromise: Promise<void> | null = null; // in-flight Promise resolved on 'online' / rejected on 'error' or cancel
let connectResolve: (() => void) | null = null;
let connectReject: ((reason?: unknown) => void) | null = null;

let trysteroMod: typeof trystero | null = null;

type RelaySocket = WebSocket;
type RelayRow = {
  readyState: number;
  probe?: RelayProbeResult;
  events: number;
  okAccepted: number;
  okRejected: number;
  lastReason?: string;
  rateLimited: number;
  closed: number;
  notices: number;
};
const relayRows = new Map<string, RelayRow>();
const observedSockets = new WeakSet<RelaySocket>();
const relayDebug = (event: string, detail: unknown) => {
  if (readLocalStorage("yore.network.relayDebug") === "1")
    console.debug("[network-relay]", event, detail);
};
function relayRow(url: string): RelayRow {
  let row = relayRows.get(url);
  if (!row) {
    row = {
      readyState: 0,
      events: 0,
      okAccepted: 0,
      okRejected: 0,
      rateLimited: 0,
      closed: 0,
      notices: 0,
    };
    relayRows.set(url, row);
  }
  return row;
}
function observeRelaySockets(): void {
  const sockets = trystero.getRelaySockets() as Record<string, RelaySocket>;
  for (const [url, socket] of Object.entries(sockets)) {
    const row = relayRow(url);
    row.readyState = socket.readyState;
    if (observedSockets.has(socket)) continue;
    observedSockets.add(socket);
    socket.addEventListener("message", (message) => {
      try {
        const frame = JSON.parse(String(message.data));
        const kind = frame[0];
        if (kind === "EVENT") row.events++;
        if (kind === "OK") {
          if (frame[2]) row.okAccepted++;
          else {
            row.okRejected++;
            row.lastReason = String(frame[3] ?? "");
            if (row.lastReason.startsWith("rate-limited:")) row.rateLimited++;
          }
        }
        if (kind === "CLOSED") {
          row.closed++;
          row.lastReason = String(frame[2] ?? "");
          if (row.lastReason.startsWith("rate-limited:")) row.rateLimited++;
        }
        if (kind === "NOTICE") {
          row.notices++;
          row.lastReason = String(frame[1] ?? "");
        }
        if (["EVENT", "OK", "CLOSED", "NOTICE"].includes(kind))
          relayDebug("frame", { url, kind, reason: row.lastReason });
      } catch {}
    });
    socket.addEventListener("open", () => relayDebug("open", { url }));
    socket.addEventListener("error", () => relayDebug("error", { url }));
    socket.addEventListener("close", () => relayDebug("close", { url }));
  }
}
function dumpRelays(): Record<string, RelayRow> {
  observeRelaySockets();
  return Object.fromEntries(
    [...relayRows].map(([url, row]) => [
      url,
      {
        ...row,
        readyState:
          (trystero.getRelaySockets() as Record<string, RelaySocket>)[url]?.readyState ?? 3,
      },
    ]),
  );
}
(globalThis as { yoreNetRelays?: { dump: typeof dumpRelays } }).yoreNetRelays = {
  dump: dumpRelays,
};

// Persistent opt-in diagnostics for discovery without logging message payloads.
// Enable with localStorage["yore.network.discoveryDebug"] = "1".
function discoveryDebug(event: string, detail: Record<string, unknown> = {}) {
  try {
    if (readLocalStorage("yore.network.discoveryDebug") !== "1") return;
    console.debug("[network-discovery]", event, {
      ...detail,
      relays: Object.fromEntries(
        Object.entries(trystero.getRelaySockets() as Record<string, { readyState: number }>).map(
          ([url, socket]) => [url, socket.readyState],
        ),
      ),
    });
  } catch {}
}

function setState(next: NetworkState, { error = null }: { error?: ConnectError | null } = {}) {
  if (state === next) return;
  discoveryDebug("state", { previous: state, next });
  state = next;
  lastError = error;
  stateProp.set(next); // fires subscribers with (next, prev)
}

/**
 * Whether the desktop is on YoreNet now: `networkState`'s current value.
 *
 * @example
 * ```wren
 * import "system/yorenet" for YoreNet
 * System.print(YoreNet.getState() == YoreNet.networkState) //> true
 * ```
 */
export function getState(): NetworkState {
  return state;
}

/**
 * Why the last attempt to come online failed, or null.
 *
 * Set as the state turns "offline" (so a change handler can read it at
 * once) and cleared by the next change.
 */
export function getLastError(): ConnectError | null {
  return lastError;
}

export function getTrystero() {
  if (!trysteroMod) throw new Error("network: not online — call ensureOnline() first");
  return (trysteroProxy ||= makeTrysteroProxy(trysteroMod));
}

// Loopback target sentinel. Pass it as the `target` of a wrapped makeAction
// send (`send(payload, SELF)`) to deliver the message to THIS peer's own
// receive handler for that action. Trystero never echoes your own messages,
// so apps that need "talk to myself" (mail to your own address, a page
// served to yourself, an IM to yourself) route here. Delivery is deferred +
// structured-cloned so it behaves exactly like a real inbound message, and
// it is NOT counted as network traffic. Opt-in per send — broadcasts are
// untouched, so the "I never see myself" assumption other apps rely on
// stays intact.
export const SELF = Symbol("yore.network.self");

function cloneForLoopback(data: unknown) {
  try {
    return structuredClone(data);
  } catch {
    try {
      return JSON.parse(JSON.stringify(data));
    } catch {
      return data;
    }
  }
}

// ── Room + peer tracking ───────────────────────────────────────────────
// We wrap trystero.joinRoom so every room any app creates registers with
// us. Onpeer-join / onpeer-leave hooks update a central peer-count
// (de-duplicated by peerId across all rooms, since one remote peer may
// be in multiple rooms with us). The tray icon + modal read from here.

type NativeRoom = ReturnType<typeof trystero.joinRoom>;
type LegacySend = (data: unknown, target?: unknown, metadata?: unknown) => Promise<void>;
type LegacyReceive = (
  handler: (data: unknown, peerId: string, metadata?: unknown) => unknown,
) => void;
export type InstrumentedRoom = Omit<NativeRoom, "makeAction" | "onPeerJoin" | "onPeerLeave"> & {
  leave(): Promise<void>;
  makeAction(name: string): [LegacySend, LegacyReceive];
  onPeerJoin(fn: (peerId: string) => void): void;
  onPeerLeave(fn: (peerId: string) => void): void;
};
type TrysteroAdapter = Pick<typeof trystero, "selfId"> & {
  joinRoom(...args: Parameters<typeof trystero.joinRoom>): InstrumentedRoom;
};

let trysteroProxy: TrysteroAdapter | null = null;
const trackedRooms = new Map(); // room -> { roomId, joinedAt }
let peerStatsTimer: number | null = null;

function makeTrysteroProxy(m: typeof trystero) {
  // Don't deep-proxy — just replace joinRoom so users get the
  // instrumented rooms, everything else passes straight through.
  return new Proxy(m, {
    get(t, k) {
      if (k === "joinRoom") return instrumentedJoinRoom;
      return (t as Record<string | symbol, unknown>)[k];
    },
  }) as unknown as TrysteroAdapter;
}

// Trystero's joinRoom is (config, roomId, ...). Inject a configured TURN
// server unless the caller already set one — apps that want their own TURN
// setup win — and the host's WebRTC class as its
// rtcPolyfill (the browser's own; libdatachannel's on the native host), so
// every host connects peers the same way.
type JoinRoomArgs = Parameters<typeof trystero.joinRoom>;

// A loopback relay makes real two-peer WebRTC checks deterministic when the
// public Nostr relays rate-limit CI. It is opt-in through a test URL or a
// native test process environment variable; ordinary YoreNet keeps its own
// relay selection.
const TEST_RELAY = (() => {
  let value: string | undefined;
  try {
    const params = new URLSearchParams(location.search);
    if (params.get("mocknet") === "1") value = params.get("netrelay") ?? undefined;
  } catch {
    // Native hosts have no location.
  }
  if (!value)
    value = (globalThis as { Bun?: { env?: { YORE_NET_TEST_RELAY?: string } } }).Bun?.env
      ?.YORE_NET_TEST_RELAY;
  if (!value) return null;
  try {
    const url = new URL(value);
    if (
      (url.protocol === "ws:" || url.protocol === "wss:") &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    )
      return url.href;
  } catch {
    // Invalid test relay URLs are ignored.
  }
  return null;
})();

function withHostConfig(args: JoinRoomArgs): JoinRoomArgs {
  const [config, ...rest] = args;
  if (!config || typeof config !== "object") return args;
  const turnServer = getTurnServer();
  // Loopback signaling tests avoid external ICE traffic. An explicitly
  // configured loopback TURN server is safe to use for relay-only tests.
  const testTurnServer =
    TEST_RELAY &&
    turnServer &&
    /^turns?:(?:127\.0\.0\.1|localhost|\[::1\])(?::|\?|$)/i.test(turnServer.urls)
      ? turnServer
      : null;
  const given = config as {
    turnConfig?: unknown;
    rtcConfig?: Record<string, unknown>;
    rtcPolyfill?: unknown;
    relayConfig?: unknown;
  };
  const rtcPolyfill = given.rtcPolyfill ?? networkHost().peerConnection() ?? undefined;
  return [
    {
      ...config,
      // Loopback peer tests must not contact public STUN/TURN services or
      // route desktop pixels through one. Trystero's rtcConfig overrides its
      // built-in ICE defaults as well as the turnConfig injected below.
      ...(TEST_RELAY
        ? {
            turnConfig: testTurnServer ? [testTurnServer] : [],
            rtcConfig: { ...given.rtcConfig, iceServers: testTurnServer ? [testTurnServer] : [] },
          }
        : given.turnConfig == null && turnServer
          ? { turnConfig: [turnServer] }
          : {}),
      ...(rtcPolyfill ? { rtcPolyfill } : {}),
      relayConfig: relayConfigFor(given, TEST_RELAY),
    },
    ...rest,
  ] as JoinRoomArgs;
}

function instrumentedJoinRoom(...args: JoinRoomArgs) {
  // Trystero signature: joinRoom(config, roomId, ...). Stash roomId so
  // the Internals app's Network tab can label connections + messages.
  const roomId = typeof args[1] === "string" ? args[1] : "(unknown)";
  const mod = trysteroMod;
  if (!mod) throw new Error("network: not online — call ensureOnline() first");
  discoveryDebug("room-join", { appId: (args[0] as { appId?: string })?.appId, roomId });
  const nativeRoom = mod.joinRoom(...withHostConfig(args));
  observeRelaySockets();
  const room = new Proxy(nativeRoom, {
    get(target, key) {
      if (key === "makeAction") return instrumentedMakeAction;
      if (key === "onPeerJoin") return addJoinSubscriber;
      if (key === "onPeerLeave") return addLeaveSubscriber;
      if (key === "leave") return leave;
      return Reflect.get(target, key);
    },
  }) as unknown as InstrumentedRoom;
  trackedRooms.set(room, { roomId, joinedAt: Date.now() });

  // Trystero 0.26 uses callback properties for peer events. The native
  // room has one callback per event; this adapter fans it out to every
  // service subscribing through YoreNet. Joining subscribers immediately
  // hear peers that were already active.
  const joinSubs = new Set<(peerId: string) => void>();
  const leaveSubs = new Set<(peerId: string) => void>();
  nativeRoom.onPeerJoin = (peerId: string) => {
    discoveryDebug("peer-join", { roomId, peerId });
    notifyPeerStats();
    for (const fn of joinSubs) {
      try {
        fn(peerId);
      } catch (e) {
        console.error("[network] onPeerJoin sub threw:", e);
      }
    }
  };
  nativeRoom.onPeerLeave = (peerId: string) => {
    discoveryDebug("peer-leave", { roomId, peerId });
    notifyPeerStats();
    for (const fn of leaveSubs) {
      try {
        fn(peerId);
      } catch (e) {
        console.error("[network] onPeerLeave sub threw:", e);
      }
    }
  };
  function addJoinSubscriber(fn: (peerId: string) => void) {
    joinSubs.add(fn);
    try {
      for (const peerId of Object.keys(room.getPeers?.() || {})) {
        try {
          fn(peerId);
        } catch (e) {
          console.error("[network] onPeerJoin replay threw:", e);
        }
      }
    } catch {}
  }
  function addLeaveSubscriber(fn: (peerId: string) => void) {
    leaveSubs.add(fn);
  }

  // Wrap makeAction so every send/recv on this room increments the
  // TX/RX byte counters. Each makeAction returns [send, recv] — we
  // wrap send to count outbound bytes immediately, and wrap the recv
  // handler-setter so when the app passes its handler we wrap THAT
  // and count inbound bytes when the handler fires.
  function instrumentedMakeAction(actionName: string): [LegacySend, LegacyReceive] {
    const action = nativeRoom.makeAction(actionName);
    // Captured so a loopback send (target === SELF) can hand the payload
    // straight to this action's own receive handler.
    let localHandler: ((data: unknown, peerId: string, meta: unknown) => unknown) | null = null;
    const wrappedSend: LegacySend = (data: unknown, target?: unknown, meta?: unknown) => {
      if (target === SELF) {
        if (localHandler) {
          const handler = localHandler;
          const copy = cloneForLoopback(data);
          queueMicrotask(() => {
            try {
              Promise.resolve(handler(copy, SELF as unknown as string, meta)).catch((e) =>
                console.error("[network] loopback handler threw:", actionName, e),
              );
            } catch (e) {
              console.error("[network] loopback handler threw:", actionName, e);
            }
          });
        }
        return Promise.resolve();
      }
      txMsgs += 1;
      const size = approxByteSize(data);
      txBytes += size;
      recordMessage({
        direction: "tx",
        action: actionName,
        roomId,
        peerId: null,
        target: target ?? null,
        size,
        payload: data,
        meta: meta ?? null,
      });
      return action
        .send(data as Parameters<typeof action.send>[0], {
          target: target as string | undefined,
          metadata: meta as Parameters<typeof action.send>[1] extends { metadata?: infer M }
            ? M
            : never,
        })
        .catch((error: unknown) => {
          // Existing service senders are fire-and-forget. A peer disappearing
          // between lookup and send must not turn into an unhandled rejection.
          discoveryDebug("action-send-error", { roomId, actionName, error: String(error) });
        });
    };
    const wrappedRecv: LegacyReceive = (handler) => {
      localHandler = handler;
      action.onMessage = (data: unknown, context: { peerId: string; metadata?: unknown }) => {
        rxMsgs += 1;
        const size = approxByteSize(data);
        rxBytes += size;
        recordMessage({
          direction: "rx",
          action: actionName,
          roomId,
          peerId: context.peerId,
          target: null,
          size,
          payload: data,
          meta: context.metadata ?? null,
        });
        return Promise.resolve(handler(data, context.peerId, context.metadata)).then(() => {});
      };
    };
    return [wrappedSend, wrappedRecv];
  }

  // When the app calls room.leave(), drop our tracking.
  function leave() {
    trackedRooms.delete(room);
    const r = nativeRoom.leave();
    notifyPeerStats();
    return r;
  }
  notifyPeerStats();
  // Polling fallback covers the pre-event window where peers exist in
  // getPeers() but onPeerJoin hasn't fired yet. With the fan-out wrapper
  // above, events are reliable; polling just catches the early race.
  startPeerStatsPolling();
  return room;
}

// Aggregate live peer count across every tracked room. De-duplicate by
// peerId since one peer often sits in multiple rooms (Buzz lobby +
// DOOM lobby etc.). `peerStats` carries it on the bus.
function currentPeerStats(): PeerStats {
  const peers = new Set();
  let roomCount = 0;
  for (const room of trackedRooms.keys()) {
    roomCount++;
    try {
      const ids = Object.keys(room.getPeers?.() || {});
      for (const id of ids) peers.add(id);
    } catch {
      /* ignore */
    }
  }
  return {
    peerCount: peers.size,
    roomCount,
    txBytes,
    rxBytes,
    txMsgs,
    rxMsgs,
  };
}

/** One room the desktop is in. */
export interface JoinedRoom {
  /** The room's name. */
  readonly roomId: string;
  /** When it was joined, in milliseconds since 1970. */
  readonly joinedAt: number;
  /** The peers in it, by peer id. */
  readonly peers: string[];
}

/** Every room the desktop is in now, with its peers (Internals' Network tab). */
export function getConnections(): JoinedRoom[] {
  const out: JoinedRoom[] = [];
  for (const [room, meta] of trackedRooms) {
    let peers: string[] = [];
    try {
      peers = Object.keys(room.getPeers?.() || {});
    } catch {}
    out.push({ roomId: meta.roomId, joinedAt: meta.joinedAt, peers });
  }
  return out;
}

// TX/RX counters across all tracked rooms. Bytes are approximate
// (size of the JS value handed to send/recv — Trystero further
// serialises before WebRTC framing, so the wire count is a bit
// higher, but this is the right relative signal). Reset on disconnect.
let txBytes = 0;
let rxBytes = 0;
let txMsgs = 0;
let rxMsgs = 0;
function approxByteSize(v: unknown) {
  if (v == null) return 0;
  if (typeof v === "string") return v.length;
  if (v instanceof ArrayBuffer) return v.byteLength;
  if (ArrayBuffer.isView(v)) return v.byteLength;
  if (typeof v === "object") {
    try {
      return JSON.stringify(v).length;
    } catch {
      return 0;
    }
  }
  return 0;
}

// ── Message log ────────────────────────────────────────────────────────
// In-memory ring buffer of TX/RX envelopes for the Internals app's Network
// tab. Each entry holds a reference to the original payload so a
// row-detail view can show the full data. The log is also re-emitted as
// a bus signal so consumers can subscribe live. Capped at MSG_LOG_CAP;
// preserved across reconnects so a user can inspect what happened
// right before a disconnect.
/** The bus topic each YoreNet message is announced on as it goes (raw, unlike `getMessageLog`). */
export const TOPIC_NETWORK_MESSAGE = "yore.network.message";
const MSG_LOG_CAP = 500;

interface MessageEnvelope {
  direction: "tx" | "rx";
  action: string;
  roomId: string;
  peerId: string | null;
  target: unknown;
  size: number;
  payload: unknown;
  meta: unknown;
  id?: number;
  ts?: number;
}

const messageLog: MessageEnvelope[] = [];
let messageSeq = 0;

function recordMessage(envelope: MessageEnvelope) {
  envelope.id = ++messageSeq;
  envelope.ts = performance.now();
  messageLog.push(envelope);
  if (messageLog.length > MSG_LOG_CAP) messageLog.shift();
  busEmit(TOPIC_NETWORK_MESSAGE, envelope);
}

/** One message the desktop sent or received on YoreNet. */
export interface NetworkMessage {
  /** Its number, counting from the first message since the page loaded. */
  readonly id: number;
  /** When, in milliseconds on the page's clock. */
  readonly ts: number;
  /** "tx" (sent) or "rx" (received). */
  readonly direction: "tx" | "rx";
  /** The channel (Trystero action) it went on. */
  readonly action: string;
  /** The room. */
  readonly roomId: string;
  /** Who sent it (received messages), or null. */
  readonly peerId: string | null;
  /** Who it was sent to (null: everyone in the room). */
  readonly target: string | null;
  /** Its approximate size in bytes. */
  readonly size: number;
  /** What it carried, as a value (bytes are shown as "<n bytes>"); null for a program, which sees traffic, not content. */
  readonly payload: JsonValue;
}

/** Who asks for the message log (the caller supplies it). */
export interface MessageLogOptions {
  /** The program asking: a program is shown every message but none of
   *  their payloads (other apps' IMs and letters travel here). The
   *  desktop's own code (Internals) passes none and sees everything. */
  readonly program?: Program;
}

// A payload as a plain value: bytes and other non-JSON things as text.
function jsonSafe(v: unknown, depth = 0): JsonValue {
  if (v == null) return null;
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  if (v instanceof ArrayBuffer) return `<${v.byteLength} bytes>`;
  if (ArrayBuffer.isView(v)) return `<${v.byteLength} bytes>`;
  if (depth > 8) return "…";
  if (Array.isArray(v)) return v.map((x) => jsonSafe(x, depth + 1));
  if (typeof v === "object")
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, jsonSafe(x, depth + 1)]),
    );
  return String(v);
}

/** The last 500 messages the desktop sent and received on YoreNet, oldest first (a program sees no payloads). */
export function getMessageLog(options: MessageLogOptions = {}): NetworkMessage[] {
  const withPayload = !options.program;
  return messageLog.map((m) => ({
    id: m.id ?? 0,
    ts: m.ts ?? 0,
    direction: m.direction,
    action: m.action,
    roomId: m.roomId,
    peerId: m.peerId,
    target: typeof m.target === "string" ? m.target : m.target === SELF ? "(self)" : null,
    size: m.size,
    payload: withPayload ? jsonSafe(m.payload) : null,
  }));
}

/** Empties the message log. */
export function clearMessageLog(): void {
  messageLog.length = 0;
}

let notifyPeerStatsQueued = false;
function notifyPeerStats() {
  // Coalesce sync bursts (multiple rooms reporting at once) into a
  // single microtask emit so subscribers only re-render once.
  if (notifyPeerStatsQueued) return;
  notifyPeerStatsQueued = true;
  queueMicrotask(() => {
    notifyPeerStatsQueued = false;
    const stats = currentPeerStats();
    // Publish to the bus so any module can subscribe via
    // peerStats.on(...). Object identity changes every tick so
    // property's Object.is dedupe never blocks the emit (we tolerate
    // a notify on every poll).
    peerStats.set(stats);
  });
}

// Poll getPeers() periodically as a safety net for the pre-event
// window where peers exist in getPeers() but onPeerJoin hasn't fired
// yet. The fan-out wrapper in instrumentedJoinRoom guarantees app
// handlers can't clobber the stats handler, so this is purely a race
// catcher — cheap (object-key count over a handful of rooms).
function startPeerStatsPolling() {
  if (peerStatsTimer) return;
  let lastKey = "";
  peerStatsTimer = setInterval(() => {
    const stats = currentPeerStats();
    const key = stats.peerCount + ":" + stats.roomCount;
    if (key !== lastKey) {
      lastKey = key;
      notifyPeerStats();
    }
  }, 3000);
}

// ── WebRTC probe (moved from apps/buzz/net.js) ────────────────────
// Hit several public STUN servers so a single slow/rate-limited one
// doesn't make the probe spuriously fail. Whichever answers first wins.
const STUN_URLS = [
  "stun:stun.l.google.com:19302",
  "stun:stun.cloudflare.com:3478",
  "stun:global.stun.twilio.com:3478",
];

// Dev/test seam: `?mocknet=1` forces the connect sequence to succeed without
// real signaling relays (which need the internet), so the online state and
// Status-window stats can be exercised headless / in the visual harness.
// Only the reachability probes short-circuit; setState('online') still runs.
// Strictly opt-in via the query param; no effect otherwise.
const MOCK_NET =
  TEST_RELAY !== null ||
  (() => {
    try {
      return new URLSearchParams(location.search).get("mocknet") === "1";
    } catch {
      return false;
    }
  })();

async function probeWebrtc(opts: {
  timeoutMs?: number;
  attempts?: number;
  onHost?: () => void;
  onSrflx?: (s: string) => void;
}) {
  if (MOCK_NET) return { ok: true, reason: "mock-network", candidates: [] };
  const { timeoutMs = 5000, attempts = 2, onHost, onSrflx } = opts || {};
  for (let i = 0; i < attempts; i++) {
    const result = await probeWebRtcConnectivity(STUN_URLS, timeoutMs, {
      onHostCandidate: onHost,
      onReflexiveCandidate: onSrflx,
    });
    console.log(
      "[network] WebRTC probe attempt",
      i + 1,
      "→",
      result.ok ? "ok" : "failed",
      "·",
      result.reason,
      "·",
      (result.candidates || []).length,
      "candidates",
    );
    if (result.ok || result.unavailable || i === attempts - 1) return result;
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, 400));
  }
  return { ok: false, reason: "no-attempts", candidates: [] };
}

// Join a throwaway room to initialize Trystero's fixed relay set, then test
// actual event delivery on each URL. OPEN alone is insufficient: some relays
// accept sockets but never deliver ephemeral events. A successful relay puts
// the desktop online immediately; the remaining probes finish in background.
async function probeRelays(
  trysteroModule: typeof trystero,
  opts: { timeoutMs?: number; onProgress?: (p: { openCount: number; total: number }) => void },
) {
  const { timeoutMs = 4000, onProgress } = opts || {};
  if (MOCK_NET) {
    discoveryDebug("relay-probe-bypassed");
    try {
      onProgress?.({ openCount: 3, total: 3 });
    } catch {}
    return true;
  }
  const slug = "probe-" + Math.random().toString(36).slice(2, 12);
  let probeRoom;
  discoveryDebug("relay-probe-start", { slug });
  try {
    probeRoom = trysteroModule.joinRoom(...withHostConfig([{ appId: "yore-net-probe" }, slug]));
  } catch (e) {
    console.warn("[network] relay probe joinRoom threw:", e);
    return false;
  }
  try {
    observeRelaySockets();
    const urls = YORENET_RELAYS;
    let completed = 0;
    let delivered = 0;
    const results = urls.map(async (url) => {
      const result = await probeRelayDelivery(
        url,
        trysteroModule.createEvent,
        (target) => new WebSocket(target),
        timeoutMs,
      );
      relayRow(url).probe = result;
      completed++;
      if (result.result === "delivered") delivered++;
      relayDebug("probe", { url, ...result });
      onProgress?.({ openCount: delivered, total: urls.length });
      return result;
    });
    // Keep every probe alive for instrumentation, while online waits only
    // for the first delivered event or for all attempts to fail.
    return await new Promise<boolean>((resolve) => {
      let done = false;
      for (const result of results)
        void result.then((value) => {
          if (!done && value.result === "delivered") {
            done = true;
            resolve(true);
          } else if (!done && completed === urls.length) {
            done = true;
            resolve(false);
          }
        });
    });
  } finally {
    try {
      discoveryDebug("relay-probe-leaving");
      // Trystero leaves asynchronously (including a 99 ms grace period).
      await probeRoom.leave();
      discoveryDebug("relay-probe-left");
    } catch {}
  }
}

// ── Connect sequence ────────────────────────────────────────────────────

let cancelRequested = false;

/**
 * Stops coming online, if the desktop is still connecting.
 *
 * The tray's Cancel, the Status window's and a program's all come here.
 */
export function cancelConnect() {
  cancelRequested = true;
}

/** Narrate the connect sequence to whatever chrome is listening. */
function setConnectProgress(text: string, frac?: number) {
  busEmit(TOPIC_NETWORK_PROGRESS, { text, frac: frac ?? null } satisfies NetworkProgress);
}

async function runConnect() {
  cancelRequested = false;

  setConnectProgress("Checking WebRTC…", 0.2);
  const webrtc = await probeWebrtc({
    onHost: () => {
      if (cancelRequested) return;
      console.log("[network] WebRTC: local host candidate up");
    },
    onSrflx: (cand: string) => {
      if (cancelRequested) return;
      const m = / typ srflx raddr ([^ ]+)/.exec(cand);
      console.log("[network] STUN-derived endpoint", m?.[0]?.trim() || "(parsed)");
    },
  });
  if (cancelRequested) return cancelledConnect();
  if (!webrtc.ok) {
    if (webrtc.unavailable)
      return failConnect("webrtc-unavailable", "YoreNet is not supported by this host yet.");
    return failConnect(
      "webrtc-blocked",
      "YoreNet could not establish a WebRTC connection. Check your network and try again.",
    );
  }

  setConnectProgress("Reaching relays…", 0.7);
  const relaysOk = await probeRelays(trystero, {
    onProgress: ({ openCount, total }) => {
      if (cancelRequested) return;
      setConnectProgress(
        `Reaching relays (${openCount}/${total})…`,
        0.7 + 0.25 * (total ? openCount / total : 0),
      );
    },
  });
  if (cancelRequested) return cancelledConnect();
  if (!relaysOk) {
    return failConnect(
      "relays-unreachable",
      "Could not reach any signaling relay. YoreNet is unreachable from here.",
    );
  }

  trysteroMod = trystero;
  setConnectProgress("Connected!", 1);
  setState("online");
  const resolve = connectResolve;
  connectPromise = null;
  connectResolve = null;
  connectReject = null;
  if (resolve) resolve();
}

function failConnect(code: string, message: string) {
  setConnectProgress("", 0);
  // Land in offline (same as a clean hangup) but stash the error so the
  // Status window can show "Last attempt failed: …" + a Retry button, and
  // the tray offers a Retry toast when the user isn't looking at Status.
  setState("offline", { error: { code, message } });
  const reject = connectReject;
  connectPromise = null;
  connectResolve = null;
  connectReject = null;
  if (reject) reject(new YoreError(message, code));
}

function cancelledConnect() {
  // If Status is open, leave it — setState('offline') flips buttons back
  // to Connect so the user can immediately retry.
  setState("offline");
  const reject = connectReject;
  connectPromise = null;
  connectResolve = null;
  connectReject = null;
  if (reject) reject(new YoreError("Connection cancelled", "cancelled"));
}

/**
 * Brings the desktop onto YoreNet, and returns once it is online.
 *
 * Already online: returns at once. Connecting: waits for the same attempt.
 * A failed attempt is an error with its `code` (see `getLastError`); the
 * tray shows the attempt as it goes.
 *
 * @example
 * ```wren
 * import "system/yorenet" for YoreNet
 * YoreNet.ensureOnline()
 * System.print(YoreNet.networkState) //> online
 * ```
 */
export async function ensureOnline(): Promise<void> {
  if (state === "online") return;
  if (state === "connecting") return connectPromise ?? undefined;

  // Build the promise consumers will await.
  const promise = new Promise<void>((resolve, reject) => {
    connectResolve = resolve;
    connectReject = reject;
  });
  connectPromise = promise;
  setState("connecting");
  // Fire-and-forget the connect sequence; consumers await connectPromise.
  // Progress is narrated on the bus — the tray turns it into a toast, and
  // the Status window is only shown when the user opens it.
  runConnect().catch((e) => console.error("[network] connect threw:", e));
  return promise;
}

/** Takes the desktop off YoreNet (while connecting, stops the attempt). */
export async function disconnect(): Promise<void> {
  if (state === "offline") return;
  // Mid-connect: behave like Cancel.
  if (state === "connecting") {
    const pending = connectPromise;
    cancelConnect();
    // The WebRTC probe may still be awaiting its host. Let runConnect see the
    // cancellation and settle before desktop teardown releases that host.
    await pending?.catch(() => {});
    return;
  }
  trysteroMod = null;
  setState("offline");
}

// XP-style "two screens flashing" activity indicator. Callers (network
// action wrappers) call this when data moves; the tray glyph briefly
// flashes. Throttled to one flash per 100ms so bursty activity (cursor
// pulses, broadcast storms) doesn't strobe — the throttle lives here so
// every consumer of the signal (today: the tray) gets the same rate.
let lastFlashTs = 0;
const FLASH_THROTTLE_MS = 100;
/** Flashes the tray's traffic glyph: data just moved ("tx" or "rx"; at most ten flashes a second). */
export function noteActivity(direction?: string): void {
  if (state !== "online") return;
  const now = Date.now();
  if (now - lastFlashTs < FLASH_THROTTLE_MS) return;
  lastFlashTs = now;
  busEmit(TOPIC_NETWORK_ACTIVITY, direction ?? null);
}

/** How many of the relays that introduce peers to each other are connected (0 offline). */
export function getRelayCount(): number {
  try {
    const sockets = (trysteroMod?.getRelaySockets?.() || {}) as Record<
      string,
      { readyState?: number }
    >;
    return Object.values(sockets).filter((s) => s && s.readyState === 1).length;
  } catch {
    return 0;
  }
}
import { YoreError } from "../../../std/errors.ts";
