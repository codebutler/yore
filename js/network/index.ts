// System-wide YoreNet service (the peer-to-peer fabric). Owns the
// Trystero singleton, the WebRTC capability probe, the tray icon that shows
// connection state, and the YoreNet status window (opened from the tray).
//
// Any app that wants the network awaits ensureOnline(). If we're
// offline, a progress toast drives the connect sequence (WebRTC probe →
// relay probe) without opening a window. Once online, all pending
// ensureOnline() calls resolve and apps can call getTrystero() to
// access the shared module for joinRoom(). The Status window stays
// available from the tray for stats / manual Connect / Disconnect.
//
// State transitions fire onChange() listeners so apps can react to
// disconnects (Buzz signs off, Paint share leaves the board).
//
// Modeled on screensaver-orchestrator.js: singleton service initialized
// once from main.js, exports a small public API, manages its own state.

import {
  add as addTray,
  update as updateTray,
  setStyleVars as setTrayStyleVars,
  flashActivity as flashTrayActivity,
} from "../taskbar/tray.ts";
import { mountWindow } from "../app-mount.ts";
import { showWindowGroup, hideWindowGroup } from "../window-actions.ts";
import { isMobile } from "../mobile.ts";
import { notify, notifyProgress } from "../notify.ts";
import { property as busProperty, emit as busEmit } from "../bus.ts";
import * as trystero from "../../vendor/trystero/trystero.mjs";
import { MenuItem } from "../../sdk/gui/menu.ts";
import type { Widget } from "../../sdk/gui/toolkit.ts";

// Dynamic import: this module is statically imported by main.js (part of
// the pre-swControlled boot graph), so a static import of the .ts engine
// would break the first uncontrolled page load — see main.js's
// `swControlled` comment.
function openContextMenu(x: number, y: number, items: MenuItem[]) {
  import("../../sdk/gui/menu.ts").then((m) => m.openContextMenu(x, y, items));
}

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

interface ConnectError {
  message: string;
  code: string;
}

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
  updateTrayForState();
  updateModalForState();
}

export function getState() {
  return state;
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
    updateTrayForState();
    updateModalForState();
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
  trystero: typeof import("../../vendor/trystero/trystero.mjs"),
  opts: { timeoutMs?: number; onProgress?: (p: { openCount: number; total: number }) => void },
) {
  const { timeoutMs = 4000, onProgress } = opts || {};
  if (MOCK_NET) {
    try {
      onProgress?.({ openCount: 3, total: 3 });
    } catch {}
    return true;
  }
  if (typeof trystero.getRelaySockets !== "function") return true; // can't introspect — assume ok
  const slug = "probe-" + Math.random().toString(36).slice(2, 12);
  let probeRoom;
  try {
    probeRoom = trystero.joinRoom({ appId: "yore-net-probe" }, slug);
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
      const sockets = (trystero.getRelaySockets() || {}) as Record<string, { readyState?: number }>;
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
type ConnectToast = ReturnType<typeof notifyProgress>;
let connectToast: ConnectToast | null = null;

function dismissConnectToast() {
  if (!connectToast) return;
  connectToast.dismiss();
  connectToast = null;
}

function beginConnectToast() {
  dismissConnectToast();
  connectToast = notifyProgress("Connecting…", {
    title: "YoreNet",
    actions: [
      {
        label: "Cancel",
        onClick: () => {
          cancelRequested = true;
        },
      },
    ],
  });
}

/** Drive the connecting toast + Status window (if the user has it open). */
function setConnectProgress(text: string, frac?: number) {
  setStatus(text);
  if (frac != null) setProgress(frac);
  connectToast?.update(frac == null ? { text } : { text, value: Math.round(frac * 100), max: 100 });
}

async function runConnect() {
  cancelRequested = false;
  beginConnectToast();

  // Status window may already be open (tray → Status… / Connect). Refresh
  // its connecting chrome if so — do NOT mount/show it for app-driven dials.
  if (modalEls) updateModalForState();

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
  const toast = connectToast;
  connectToast = null;
  toast?.done("Connected!");
  const resolve = connectResolve;
  connectPromise = null;
  connectResolve = null;
  connectReject = null;
  if (resolve) resolve();
}

function failConnect(code: string, message: string) {
  dismissConnectToast();
  setStatus("");
  setProgress(0);
  // Land in offline (same as a clean hangup) but stash the error so the
  // Status window can show "Last attempt failed: …" + a Retry button, and
  // a toast offers Retry when the user isn't looking at Status.
  setState("offline", { error: { code, message } });
  const reject = connectReject;
  connectPromise = null;
  connectResolve = null;
  connectReject = null;
  if (reject) reject(Object.assign(new Error(code), { code }));
  if (!userOpenedModal) {
    notify(message || code, {
      title: "YoreNet",
      timeout: 8000,
      actions: [{ label: "Retry", onClick: () => ensureOnline().catch(() => {}) }],
    });
  }
}

function cancelledConnect() {
  dismissConnectToast();
  // If Status is open, leave it — setState('offline') flips buttons back
  // to Connect so the user can immediately retry.
  setState("offline");
  const reject = connectReject;
  connectPromise = null;
  connectResolve = null;
  connectReject = null;
  if (reject) reject(Object.assign(new Error("cancelled"), { code: "cancelled" }));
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
  // Progress is a toast — the Status window is only shown when the user
  // opens it from the tray.
  runConnect().catch((e) => console.error("[network] connect threw:", e));
  return promise;
}

export async function disconnect() {
  if (state === "offline") return;
  // Mid-connect: behave like Cancel.
  if (state === "connecting") {
    cancelRequested = true;
    return;
  }
  trysteroMod = null;
  setState("offline");
}

/** Open the YoreNet Status window (tray Status… / visual harness). */
export function openNetworkStatus() {
  userOpenedModal = true;
  return showModal();
}

// XP-style "two screens flashing" activity indicator. Callers (network
// action wrappers) call this when data moves; the tray glyph briefly
// flashes. Throttled to one flash per 100ms so bursty activity (cursor
// pulses, broadcast storms) doesn't strobe.
let lastFlashTs = 0;
const FLASH_THROTTLE_MS = 100;
export function noteActivity(_direction?: string) {
  if (state !== "online") return;
  const now = Date.now();
  if (now - lastFlashTs < FLASH_THROTTLE_MS) return;
  lastFlashTs = now;
  flashTrayActivity(TRAY_ID);
}

// ── Tray icon ───────────────────────────────────────────────────────────

const TRAY_ID = "network";

// ONE glyph for every YoreNet surface — the node-graph `px-chart-network`.
// State is carried by COLOR rather than by swapping the sprite, so the tray
// keeps a stable, recognizable YoreNet mark (it used to swap px-modem for a
// px-cellular-signal-* ramp, which read as three unrelated icons).
const TRAY_ICON = "px-chart-network";

// State → tint. Tokens only (never raw hex) so both themes track — .px-icon
// paints with `background-color: currentColor`, so setting `color` on the
// tray element tints the mask.
//   offline    : dim  — present but inert
//   connecting : warn — in progress
//   online     : accent at 0 peers (reachable, nobody around yet),
//                success once at least one peer is connected
const TRAY_COLOR = {
  offline: "rgb(var(--c-fg) / 0.45)",
  connecting: "rgb(var(--c-warn) / 0.95)",
  alone: "rgb(var(--c-accent) / 0.9)",
  peered: "rgb(var(--c-success) / 0.95)",
} as const;

const LABEL_PER_STATE: Record<string, string> = {
  offline: "YoreNet — offline",
  connecting: "YoreNet — connecting…",
};

function updateTrayForState() {
  let label, color;
  if (state === "online") {
    const { peerCount } = getPeerStats();
    color = peerCount > 0 ? TRAY_COLOR.peered : TRAY_COLOR.alone;
    label =
      peerCount === 0
        ? "YoreNet — online (no peers found yet)"
        : `YoreNet — online (${peerCount} peer${peerCount === 1 ? "" : "s"})`;
  } else {
    color = state === "connecting" ? TRAY_COLOR.connecting : TRAY_COLOR.offline;
    label = LABEL_PER_STATE[state] || LABEL_PER_STATE.offline;
  }
  // The peer count moved out of the glyph and into the tooltip + Status
  // window; the tint distinguishes connected-with-peers from alone.
  updateTray(TRAY_ID, { icon: TRAY_ICON, attention: false, label });
  setTrayStyleVars(TRAY_ID, { color });
}

function trayClick() {
  // Toggle: if Status is open, close it; otherwise show it. Manual tray
  // click never auto-dials — Connect (in Status) / tray Connect… /
  // ensureOnline() from apps are the dial paths.
  if (modalWin && !modalWin.classList.contains("minimized")) {
    hideModal();
  } else {
    openNetworkStatus();
  }
}

function trayContext(e: { clientX: number; clientY: number }) {
  const items: MenuItem[] = [];
  if (state === "online") {
    items.push({ label: "Disconnect", action: () => disconnect() });
  } else if (state === "connecting") {
    items.push({
      label: "Cancel",
      action: () => {
        cancelRequested = true;
      },
    });
  } else {
    items.push({ label: "Connect…", action: () => ensureOnline().catch(() => {}) });
  }
  items.push({
    label: "Status…",
    action: () => openNetworkStatus(),
  });
  openContextMenu(e.clientX, e.clientY, items);
}

// ── YoreNet Status window ───────────────────────────────────────────────
//
// Optional Status UI built from sdk/gui toolkit widgets — every visual
// property is a fluent call, so the app has zero style.css (the classic
// template.html + style.css + loadTemplate path this module used to ride is
// retired, epic #420 Phase 4). This module is statically imported by main.ts,
// so it lazy-loads the toolkit inside ensureModal() (always post-boot, when
// the user opens Status from the tray) rather than pulling it into the boot
// graph — same discipline as js/run-dialog.ts. App-driven ensureOnline()
// uses a progress toast and does not mount this window.

type ModalWin = Awaited<ReturnType<typeof mountWindow>>;
// The modal body's controls, as toolkit WIDGETS (not raw elements) — the
// controller below drives them entirely through Widget methods
// (.text/.style/.on/.attr/.setHidden), never `.el`.
interface ModalEls {
  connect: Widget;
  retry: Widget;
  cancel: Widget;
  disconnect: Widget;
  status: Widget;
  progress: Widget;
  error: Widget;
  progressWrap: Widget;
  stats: Widget;
  statPeers: Widget;
  statRooms: Widget;
  statRelays: Widget;
  statTx: Widget;
  statRx: Widget;
}
let modalWin: ModalWin | null = null;
let modalEls: ModalEls | null = null;
let modalPromise: Promise<ModalWin> | null = null; // in-flight ensureModal() mount, shared by concurrent callers
// True when the user explicitly opened Status (tray click or "Status…").
// Fail toasts with a Retry action are skipped while Status is open — the
// window already shows the error + Retry button.
let userOpenedModal = false;

// Toolkit pieces the modal body needs — imported once, on first mount. Kept
// out of the static graph (see the section header): network/index.ts is in
// main.ts's import chain, and run-dialog established the lazy pattern.
type ToolkitMod = typeof import("../../sdk/gui/toolkit.ts");
interface DialupKit {
  Box: ToolkitMod["Box"];
  Span: ToolkitMod["Span"];
  Button: ToolkitMod["Button"];
  accent: ToolkitMod["accent"];
  fg: ToolkitMod["fg"];
}
let kitPromise: Promise<DialupKit> | null = null;
function loadKit(): Promise<DialupKit> {
  return (kitPromise ??= import("../../sdk/gui/toolkit.ts").then((m) => ({
    Box: m.Box,
    Span: m.Span,
    Button: m.Button,
    accent: m.accent,
    fg: m.fg,
  })));
}

// Toolkit widgets set `display` as an inline style (flex/grid/block), which
// beats the UA `[hidden]{display:none}` rule the classic markup relied on —
// so `Widget.setHidden` (the `hidden` attribute) is NOT equivalent here and
// show/hide instead toggles inline `display` explicitly, through
// `.style()`/`.readStyle()`. The natural (shown) display is whatever the
// widget's fluent calls left inline ("" = let the base sheet's
// `button`/block default apply; `stats`'s `.gridCols()` left "grid").
const naturalDisplay = new WeakMap<Widget, string>();
function hideable<T extends Widget>(w: T): T {
  naturalDisplay.set(w, w.readStyle("display"));
  return w;
}
function setShown(w: Widget, on: boolean) {
  w.style("display", on ? (naturalDisplay.get(w) ?? "") : "none");
}

// Build the dial-up card as toolkit widgets — reproduces the retired
// js/network/{template.html,style.css} exactly (260px card; accent-tinted
// modem hero; italic status line; thin progress bar; error banner; connected
// stats grid; right-aligned action row). Mobile (Windows CE) fills the
// window: hero grows, body claims the middle, actions stretch to the bottom.
function buildDialupBody(kit: DialupKit): { root: HTMLElement; els: ModalEls } {
  const { Box, Span, Button, accent, fg } = kit;
  const mobile = isMobile();

  // Bare `px-icon px-chart-network` sprite span — the classic markup used a
  // single px-icon span (48px tall exactly), NOT the composited Glyph widget
  // (whose .yore-glyph wrapper is 4px taller); "port what painted".
  const modem = new Span()
    .cls("px-icon")
    .cls("px-chart-network")
    .size(mobile ? 96 : 48);
  modem.attr("aria-hidden", "true");
  const logo = new Box()
    .flexCol()
    .items("center")
    .justify("center")
    .bg(accent(0.06))
    .borderBottom(accent(0.3))
    .color(accent(0.9))
    .child(modem);
  if (mobile) logo.flexNone().padT(36).padX(20).padB(28);
  else logo.padT(18).padX(12).padB(14);

  const status = new Box()
    .color(accent(0.9))
    .italic()
    .minH(17)
    .size(mobile ? 16 : 13);

  const progress = new Box()
    .absolute()
    .left(0)
    .top(0)
    .bottom(0)
    .w("0%")
    .bg(accent(0.5))
    .transition("width", 250, "linear");
  const progressWrap = new Box()
    .h(6)
    .bg(accent(0.06))
    .border(accent(0.3))
    .clip()
    .relative()
    .child(progress);

  const error = new Box()
    .size(13)
    .color(fg(0.9))
    .bg(accent(0.06))
    .border(accent(0.3))
    .padY(5)
    .padX(7);

  const statValue = () => new Box().align("right").tabularNums();
  const statLabel = (t: string) => new Box().text(t).letterSpacing(0.08).opacity(0.7);
  const statPeers = statValue();
  const statRooms = statValue();
  const statRelays = statValue();
  const statTx = statValue();
  const statRx = statValue();
  const stats = new Box()
    .gridCols("1fr auto")
    .gap("2px 12px")
    .padY(8)
    .padX(10)
    .bg(accent(0.04))
    .border(accent(0.2))
    .font('"Geist Mono", monospace')
    .size(12)
    .color(fg(0.85))
    .children([
      statLabel("Peers"),
      statPeers,
      statLabel("Rooms"),
      statRooms,
      statLabel("Relays"),
      statRelays,
      statLabel("TX"),
      statTx,
      statLabel("RX"),
      statRx,
    ]);

  const body = new Box().flexCol().child(status).child(progressWrap).child(error).child(stats);
  if (mobile) body.grow().gap(16).padT(20).padX(24).padB(20).size(16);
  else body.gap(10).padT(14).padX(14).padB(4).minH(70);

  const mkBtn = (label: string) => {
    // Plain base-sheet button face (content width) — the classic markup's
    // bare <button>s carried no min-width, so reset the toolkit Button's
    // 72px command-button minimum ("port what painted").
    const b = new Button(label).minW(0);
    if (mobile) b.grow().minH(48).size(15);
    return b;
  };
  const cancel = mkBtn("Cancel");
  const retry = mkBtn("Retry");
  const disconnect = mkBtn("Disconnect");
  const connect = mkBtn("Connect");
  const actions = new Box()
    .flexRow()
    .flexWrap("wrap")
    .gap(mobile ? 10 : 6)
    .child(cancel)
    .child(retry)
    .child(disconnect)
    .child(connect);
  if (mobile) {
    // Classic used `justify-content: stretch`, which flexbox treats as
    // flex-start; the buttons fill the row via `.grow()` (flex:1 1 auto)
    // regardless, so no justify is needed here.
    actions.padT(14).padX(24).padB(14);
    // env(safe-area-inset-bottom) can't be expressed as a fluent px call —
    // route it through the escape-valve .style() method instead of .el, to
    // keep the notch inset the classic sheet had.
    actions.style("padding-bottom", "calc(14px + env(safe-area-inset-bottom))");
  } else {
    actions.justify("end").padT(10).padX(14).padB(14);
  }

  const root = new Box().flexCol().child(logo).child(body).child(actions);
  if (mobile) root.w("100%").h("100%");
  else root.w(260);

  for (const w of [error, stats, progressWrap, connect, retry, cancel, disconnect]) hideable(w);

  const els: ModalEls = {
    status,
    progressWrap,
    progress,
    error,
    connect,
    cancel,
    retry,
    disconnect,
    stats,
    statPeers,
    statRooms,
    statRelays,
    statTx,
    statRx,
  };
  // `root.el`: the modal's mount handle, handed to mountWindow's `body`
  // array — that boundary takes a raw Node, so this is the one legitimate
  // `.el` read in this function.
  return { root: root.el, els };
}

async function ensureModal() {
  if (modalWin) return modalWin;
  // mountWindow is async (it adopts the shadow stylesheet), so a plain
  // `if (modalWin)` guard races if Status is opened twice quickly. Cache
  // the in-flight promise so concurrent callers share a single mount.
  if (modalPromise) return modalPromise;
  modalPromise = (async () => {
    const kit = await loadKit();
    const { root: bodyEl, els } = buildDialupBody(kit);
    const win = await mountWindow({
      app: "network",
      title: "YoreNet",
      minimized: true,
      utility: true,
      noMinimize: true,
      noMaximize: true,
      noTaskButton: true,
      noResize: true,
      center: true,
      isolated: true,
      // The body is sdk/gui toolkit widgets (Button etc.), so it needs the
      // layered base sheet — without it, base-sheet.js's unlayered
      // `button:hover`/`:active` rules outrank the widget's compiled
      // pseudo-state classes (issue #107; same fix as run-dialog / dialog.js).
      layeredBase: true,
      body: [bodyEl],
    });
    modalEls = els;
    // 'network' isn't in the app registry (it's a system service), so
    // glyphForApp returns null. Pin the modem glyph directly on the window
    // so the switcher's icon slot resolves it via win.getAttribute('icon').
    win.setAttribute("icon", "px-chart-network");
    // Route the titlebar × through hideModal() so it clears userOpenedModal
    // like every other close path (fail toasts reappear once Status is gone).
    win._closeAction = () => hideModal();
    els.connect.on("click", () => ensureOnline().catch(() => {}));
    els.retry.on("click", () => ensureOnline().catch(() => {}));
    els.cancel.on("click", () => {
      cancelRequested = true;
    });
    els.disconnect.on("click", () => disconnect());
    modalWin = win; // publish only once fully wired
    updateModalForState();
    return win;
  })();
  return modalPromise;
}

async function showModal() {
  await ensureModal();
  updateModalForState();
  showWindowGroup(modalWin);
}

function hideModal() {
  if (modalWin) hideWindowGroup(modalWin);
  userOpenedModal = false; // re-arm; next showModal decides afresh
}

function setStatus(text: string) {
  if (!modalEls) return;
  modalEls.status.text(text || "");
}

function setProgress(frac: number) {
  if (!modalEls) return;
  modalEls.progress.style("width", Math.round(frac * 100) + "%");
}

function updateModalForState() {
  if (!modalEls) return;
  const lastErr = state === "offline" ? lastError : null;
  // Visibility per button per state. Retry replaces Connect when the
  // previous dial failed; they do the same thing but the label tells
  // the user "you've been here before."
  setShown(modalEls.connect, state === "offline" && !lastErr);
  setShown(modalEls.retry, !!lastErr);
  setShown(modalEls.cancel, state === "connecting");
  setShown(modalEls.disconnect, state === "online");
  // Status text + error banner per state
  if (state === "offline") {
    setProgress(0);
    if (lastErr) {
      setStatus("");
      setShown(modalEls.error, true);
      modalEls.error.text(
        "Last attempt failed: " + (lastErr.message || lastErr.code || "unknown error"),
      );
    } else {
      setStatus("Not connected.");
      setShown(modalEls.error, false);
    }
  } else if (state === "online") {
    setStatus("Connected.");
    setProgress(1);
    setShown(modalEls.error, false);
  }
  // connecting state: status/progress are driven by runConnect()

  // Progress bar: only meaningful while a connect is in flight.
  // Hidden when offline / online (stats take over when online).
  setShown(modalEls.progressWrap, state === "connecting");

  // Stats panel: only visible while online.
  {
    setShown(modalEls.stats, state === "online");
    if (state === "online") {
      const { peerCount, roomCount, txMsgs, rxMsgs } = getPeerStats();
      const relayCount = (() => {
        try {
          const sockets = (trysteroMod?.getRelaySockets?.() || {}) as Record<
            string,
            { readyState?: number }
          >;
          return Object.values(sockets).filter((s) => s && s.readyState === 1).length;
        } catch {
          return 0;
        }
      })();
      modalEls.statPeers.text(String(peerCount));
      modalEls.statRooms.text(String(roomCount));
      modalEls.statRelays.text(String(relayCount));
      modalEls.statTx.text(String(txMsgs));
      modalEls.statRx.text(String(rxMsgs));
    }
  }
}

// ── Boot ────────────────────────────────────────────────────────────────

export function initNetwork() {
  addTray({
    id: TRAY_ID,
    label: LABEL_PER_STATE.offline,
    icon: TRAY_ICON,
    onClick: trayClick,
    onContextMenu: trayContext,
  });
  // The tint is a style var on the icon element, which only exists once the
  // tray has rendered it — set it through the same path every later state
  // change uses rather than leaving the first paint untinted.
  setTrayStyleVars(TRAY_ID, { color: TRAY_COLOR.offline });
}
