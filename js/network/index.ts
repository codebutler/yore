// System-wide YoreNet service — the peer-to-peer FABRIC only. Owns the
// Trystero singleton, the WebRTC/relay capability probes, the instrumented
// joinRoom (TURN injection, TX/RX counters, peer tracking), the SELF
// loopback, and the connect sequence.
//
// This module has NO UI. Its chrome lives alongside it and subscribes to the
// bus signals published here (issue #843):
//   - js/network/tray.ts          — tray icon + connect/fail toasts (always
//                                   loaded; owns initNetwork()).
//   - js/network/status-window.ts — the YoreNet Status window (loaded lazily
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

import { property as busProperty, emit as busEmit } from "../bus.ts";
import * as trystero from "../../vendor/trystero/trystero.mjs";

// ── State ───────────────────────────────────────────────────────────────

// Connection state lives on the bus as a property. Subscribers use
// stateProp.on((next, prev) => …) and call stateProp.get() to read.
// Local code in this module keeps a `state` mirror so existing comparison
// sites (`if (state === 'online')`) read naturally — the mirror is kept
// in lockstep by setState.
export const TOPIC_NETWORK_STATE = "yore.network.state";
export const networkState = busProperty(TOPIC_NETWORK_STATE, "offline");
const stateProp = networkState; // local alias — keeps the diff small below
let state = stateProp.get();

// Aggregate per-tick stats (peer count, room count, TX/RX message
// counters) published on the bus so any module can observe without
// having to ping the network module directly.
export const TOPIC_NETWORK_PEER_STATS = "yore.network.peer-stats";
export const peerStatsProp = busProperty(TOPIC_NETWORK_PEER_STATS, {
  peerCount: 0,
  roomCount: 0,
  txBytes: 0,
  rxBytes: 0,
  txMsgs: 0,
  rxMsgs: 0,
});

export interface ConnectError {
  message: string;
  code: string;
}

// Connect-sequence narration. The chrome (tray toast, Status window) renders
// these; the fabric never touches a widget. `frac` is null for a text-only
// update.
export const TOPIC_NETWORK_PROGRESS = "yore.network.progress";
export interface NetworkProgress {
  text: string;
  frac: number | null;
}

// Data moved on a wrapped action — the tray flashes its modem glyph. Throttled
// at the source (see noteActivity) so a broadcast storm can't strobe.
export const TOPIC_NETWORK_ACTIVITY = "yore.network.activity";

let lastError: ConnectError | null = null;
let connectPromise: Promise<void> | null = null; // in-flight Promise resolved on 'online' / rejected on 'error' or cancel
let connectResolve: (() => void) | null = null;
let connectReject: ((reason?: unknown) => void) | null = null;

let trysteroMod: typeof trystero | null = null;

function setState(next: string, { error = null }: { error?: ConnectError | null } = {}) {
  if (state === next) return;
  state = next;
  lastError = error;
  stateProp.set(next); // fires subscribers with (next, prev)
}

export function getState() {
  return state;
}

/**
 * The error from the most recent failed dial, or null. Set alongside the
 * 'offline' state transition (so a networkState subscriber can read it
 * immediately) and cleared by any later transition.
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

let trysteroProxy: typeof trystero | null = null;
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
  });
}

// Free public TURN — Metered's "openrelayproject" credentials are
// intentionally public, published on metered.ca, and documented for
// open use. TURN relays WebRTC data when STUN-only ICE can't punch
// through (symmetric NAT, strict firewalls). Listed on multiple
// ports/transports because real-world networks vary in what they let
// out:
//   - UDP 80         — fastest when allowed
//   - TCP 80         — fallback when UDP is blocked
//   - TCP 443        — fallback when only web ports are open
//   - TLS 443        — last resort, gets through corporate MITM proxies
// For higher SLA / volume, swap to Cloudflare TURN (free tier exists
// but needs account-scoped, time-limited credentials fetched at runtime
// — not a drop-in replacement).
const TURN_SERVERS = [
  {
    urls: "turn:openrelay.metered.ca:80",
    username: "openrelayproject",
    credential: "openrelayproject",
  },
  {
    urls: "turn:openrelay.metered.ca:80?transport=tcp",
    username: "openrelayproject",
    credential: "openrelayproject",
  },
  {
    urls: "turn:openrelay.metered.ca:443?transport=tcp",
    username: "openrelayproject",
    credential: "openrelayproject",
  },
  {
    urls: "turns:openrelay.metered.ca:443?transport=tcp",
    username: "openrelayproject",
    credential: "openrelayproject",
  },
];

// Trystero's joinRoom is (config, roomId, ...). Inject our TURN servers
// into config.turnConfig unless the caller already set one — apps that
// want their own TURN setup win.
type JoinRoomArgs = Parameters<typeof trystero.joinRoom>;

function withTurnConfig(args: JoinRoomArgs): JoinRoomArgs {
  const [config, ...rest] = args;
  if (
    config &&
    typeof config === "object" &&
    (config as { turnConfig?: unknown }).turnConfig == null
  ) {
    return [{ ...config, turnConfig: TURN_SERVERS }, ...rest] as JoinRoomArgs;
  }
  return args;
}

function instrumentedJoinRoom(...args: JoinRoomArgs) {
  // Trystero signature: joinRoom(config, roomId, ...). Stash roomId so
  // the Internals app's Network tab can label connections + messages.
  const roomId = typeof args[1] === "string" ? args[1] : "(unknown)";
  const mod = trysteroMod;
  if (!mod) throw new Error("network: not online — call ensureOnline() first");
  const room = mod.joinRoom(...withTurnConfig(args));
  trackedRooms.set(room, { roomId, joinedAt: Date.now() });

  // Trystero's room.onPeerJoin / onPeerLeave are single-handler setters:
  // each call replaces the previous handler (upstream's room.mjs assigns
  // `listeners.onPeerJoin = f`). If the network module and
  // an app both wanted to react to peer events, whichever called last
  // would win. We fix that here: install ONE real handler that fans
  // out to a subscriber set, then override room.onPeerJoin/onPeerLeave
  // so additional callers append to the set instead of clobbering.
  // Matches trystero's own quirk of firing onPeerJoin immediately for
  // already-active peers when a new subscriber registers.
  const joinSubs = new Set<(peerId: string) => void>();
  const leaveSubs = new Set<(peerId: string) => void>();
  const realOnPeerJoin = room.onPeerJoin.bind(room);
  const realOnPeerLeave = room.onPeerLeave.bind(room);
  realOnPeerJoin((peerId: string) => {
    notifyPeerStats();
    for (const fn of joinSubs) {
      try {
        fn(peerId);
      } catch (e) {
        console.error("[network] onPeerJoin sub threw:", e);
      }
    }
  });
  realOnPeerLeave((peerId: string) => {
    notifyPeerStats();
    for (const fn of leaveSubs) {
      try {
        fn(peerId);
      } catch (e) {
        console.error("[network] onPeerLeave sub threw:", e);
      }
    }
  });
  room.onPeerJoin = (fn: (peerId: string) => void) => {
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
  };
  room.onPeerLeave = (fn: (peerId: string) => void) => {
    leaveSubs.add(fn);
  };

  // Wrap makeAction so every send/recv on this room increments the
  // TX/RX byte counters. Each makeAction returns [send, recv] — we
  // wrap send to count outbound bytes immediately, and wrap the recv
  // handler-setter so when the app passes its handler we wrap THAT
  // and count inbound bytes when the handler fires.
  const realMakeAction = room.makeAction?.bind(room);
  if (realMakeAction) {
    room.makeAction = ((...mkArgs: Parameters<typeof realMakeAction>) => {
      const actionName = typeof mkArgs[0] === "string" ? mkArgs[0] : "(unnamed)";
      const [send, recv] = realMakeAction(...mkArgs);
      // Captured so a loopback send (target === SELF) can hand the payload
      // straight to this action's own receive handler.
      let localHandler: ((data: unknown, peerId: typeof SELF, meta: unknown) => void) | null = null;
      const wrappedSend = (data: unknown, target?: unknown, meta?: unknown) => {
        if (target === SELF) {
          if (localHandler) {
            const handler = localHandler;
            const copy = cloneForLoopback(data);
            queueMicrotask(() => {
              try {
                handler(copy, SELF, meta);
              } catch (e) {
                console.error("[network] loopback handler threw:", actionName, e);
              }
            });
          }
          return undefined;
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
        return (send as (...sendArgs: unknown[]) => unknown)(data, target, meta);
      };
      const wrappedRecv = (handler: (data: unknown, peerId: unknown, meta: unknown) => unknown) => {
        localHandler = handler;
        return recv((data, peerId, metadata) => {
          rxMsgs += 1;
          const size = approxByteSize(data);
          rxBytes += size;
          recordMessage({
            direction: "rx",
            action: actionName,
            roomId,
            peerId,
            target: null,
            size,
            payload: data,
            meta: metadata ?? null,
          });
          return handler(data, peerId, metadata);
        });
      };
      return [wrappedSend, wrappedRecv];
    }) as unknown as typeof room.makeAction;
  }

  // When the app calls room.leave(), drop our tracking.
  const realLeave = room.leave?.bind(room);
  if (realLeave) {
    room.leave = (...lvArgs: Parameters<typeof realLeave>) => {
      trackedRooms.delete(room);
      const r = realLeave(...lvArgs);
      notifyPeerStats();
      return r;
    };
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
// DOOM lobby etc.).
export function getPeerStats() {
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

// Snapshot of every room currently joined, with its peer list. Used by
// the Internals app's Network tab. Each entry: { roomId, joinedAt, peers: [] }.
export function getConnections() {
  const out = [];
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

export function getMessageLog() {
  return messageLog.slice();
}
export function clearMessageLog() {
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
    const stats = getPeerStats();
    // Publish to the bus so any module can subscribe via
    // peerStatsProp.on(...). Object identity changes every tick so
    // property's Object.is dedupe never blocks the emit (we tolerate
    // a notify on every poll).
    peerStatsProp.set(stats);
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
    const stats = getPeerStats();
    const key = stats.peerCount + ":" + stats.roomCount;
    if (key !== lastKey) {
      lastKey = key;
      notifyPeerStats();
    }
  }, 3000);
}

// ── WebRTC probe (moved from js/apps/buzz/net.js) ────────────────────
// Hit several public STUN servers so a single slow/rate-limited one
// doesn't make the probe spuriously fail. Whichever answers first wins.
const STUN_URLS = [
  "stun:stun.l.google.com:19302",
  "stun:stun.cloudflare.com:3478",
  "stun:global.stun.twilio.com:3478",
];

interface ProbeResult {
  ok: boolean;
  reason: string;
  error?: unknown;
  candidates?: string[];
}

function probeOnce(
  timeoutMs: number,
  opts: { onHost?: () => void; onSrflx?: (s: string) => void },
): Promise<ProbeResult> {
  const { onHost, onSrflx } = opts || {};
  return new Promise((resolve) => {
    let pc: RTCPeerConnection;
    try {
      pc = new RTCPeerConnection({ iceServers: STUN_URLS.map((u) => ({ urls: u })) });
    } catch (e) {
      resolve({ ok: false, reason: "rtcpc-construct-failed", error: e });
      return;
    }
    let done = false;
    let sawHost = false;
    const candidates: string[] = [];
    const finish = (ok: boolean, reason: string) => {
      if (done) return;
      done = true;
      try {
        pc.close();
      } catch {}
      resolve({ ok, reason, candidates });
    };
    pc.onicecandidate = (e) => {
      const c = e.candidate;
      if (!c) return;
      const s = c.candidate || "";
      candidates.push(s);
      // Host candidate fires within ms of setLocalDescription — first
      // real signal that the WebRTC stack works locally. srflx is the
      // STUN-derived public address; getting one proves the network
      // path to a STUN server is open (the actual "WebRTC works" bar).
      if (!sawHost && s.includes(" typ host ")) {
        sawHost = true;
        try {
          onHost?.();
        } catch {}
      }
      if (s.includes(" typ srflx ")) {
        try {
          onSrflx?.(s);
        } catch {}
        finish(true, "srflx-seen");
      }
    };
    pc.createDataChannel("probe");
    pc.createOffer()
      .then((o) => pc.setLocalDescription(o))
      .catch((err) => finish(false, "createOffer-failed: " + err?.message));
    setTimeout(() => finish(false, "timeout"), timeoutMs);
  });
}

// Dev/test seam: `?mocknet=1` forces the connect sequence to succeed without
// real signaling relays (which need the internet), so the online state and
// Status-window stats can be exercised headless / in the visual harness.
// Only the reachability probes short-circuit; setState('online') still runs.
// Strictly opt-in via the query param; no effect otherwise.
const MOCK_NET = (() => {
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
  if (MOCK_NET) return true;
  const { timeoutMs = 5000, attempts = 2, onHost, onSrflx } = opts || {};
  for (let i = 0; i < attempts; i++) {
    const result = await probeOnce(timeoutMs, { onHost, onSrflx });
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
    if (result.ok) return true;
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

// Signaling-relay reachability probe. Joins a throwaway room with our
// own internal appId + random slug to trigger Trystero's relay socket
// handshakes (sockets only open on first joinRoom), then waits for at
// least one socket to reach OPEN state. Leaves the room as soon as
// we've seen reachability — no peers, just relays. Random unguessable
// slug means the probe room is effectively private.
async function probeRelays(
  trysteroModule: typeof trystero,
  opts: { timeoutMs?: number; onProgress?: (p: { openCount: number; total: number }) => void },
) {
  const { timeoutMs = 4000, onProgress } = opts || {};
  if (MOCK_NET) {
    try {
      onProgress?.({ openCount: 3, total: 3 });
    } catch {}
    return true;
  }
  if (typeof trysteroModule.getRelaySockets !== "function") return true; // can't introspect — assume ok
  const slug = "probe-" + Math.random().toString(36).slice(2, 12);
  let probeRoom;
  try {
    probeRoom = trysteroModule.joinRoom({ appId: "yore-net-probe" }, slug);
  } catch (e) {
    console.warn("[network] relay probe joinRoom threw:", e);
    return false;
  }
  // Trystero opens N relay sockets on first joinRoom. We poll their
  // readyState and fire onProgress({ openCount, total }) each time
  // another one reaches OPEN — runConnect uses that to drive toast /
  // Status progress. Resolve as soon as the first socket opens;
  // remaining ones may still be in flight after we return (they'll keep
  // negotiating for app rooms).
  try {
    const start = Date.now();
    let lastOpen = -1;
    while (Date.now() - start < timeoutMs) {
      const sockets = (trysteroModule.getRelaySockets() || {}) as Record<
        string,
        { readyState?: number }
      >;
      const all = Object.values(sockets);
      const openCount = all.filter((ws) => ws && ws.readyState === 1).length;
      if (openCount !== lastOpen && all.length > 0) {
        lastOpen = openCount;
        try {
          onProgress?.({ openCount, total: all.length });
        } catch {}
      }
      if (openCount > 0) {
        console.log("[network] first relay reachable after", Date.now() - start, "ms");
        return true;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    console.warn("[network] no relay reached OPEN within", timeoutMs, "ms");
    return false;
  } finally {
    try {
      probeRoom.leave();
    } catch {}
  }
}

// ── Connect sequence ────────────────────────────────────────────────────

let cancelRequested = false;

/**
 * Abandon an in-flight dial. The chrome's Cancel affordances (toast action,
 * Status window button, tray menu) all route here rather than poking module
 * state.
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
  const webrtcOk = await probeWebrtc({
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
  if (!webrtcOk) {
    return failConnect(
      "webrtc-blocked",
      "WebRTC is blocked. YoreNet requires UDP traffic, which appears blocked on this network.",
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

export async function disconnect() {
  if (state === "offline") return;
  // Mid-connect: behave like Cancel.
  if (state === "connecting") {
    cancelConnect();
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
export function noteActivity(direction?: string) {
  if (state !== "online") return;
  const now = Date.now();
  if (now - lastFlashTs < FLASH_THROTTLE_MS) return;
  lastFlashTs = now;
  busEmit(TOPIC_NETWORK_ACTIVITY, direction ?? null);
}

/** Count of signaling relay sockets currently OPEN (0 when offline). */
export function getRelayCount() {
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
import { YoreError } from "../errors.ts";
