// The document route of YoreLink: a Yjs↔Trystero session shim for
// TypeScript editors that bind their own Y.Doc (Text, Burst, and the
// Brush/Page/Sheet/Slide/Wrench shares through internal/yorelink-doc.ts).
// Programs, and anything that shares plain values, use a Session from
// ../yorelink.ts instead — which runs on this same shim. Joins a Trystero room keyed by
// roomId, runs the state-vector handshake on peer-join, broadcasts
// local Y.Doc updates, broadcasts/receives awareness state (in-text
// cursors), and maintains an app-visible member list via
// installPresenceProtocol.
//
// Apps construct their own Y.Doc (with whatever shape — Y.Text,
// Y.Array, etc.) and an Awareness, then hand both in here. The shim
// is data-type-agnostic; what gets sync'd is whatever the Y.Doc holds.
//
// Public surface:
//   joinSession({ roomId, password, expectHostPubkey, appId, role, ydoc, awareness, hooks }) → { leave }
//
// Apps own:
//   - editor ↔ Y.Doc binding (Y.Text observer / Y.Array observer etc.)
//   - cursor rendering (read from awareness.getStates() on rAF)
//   - at-most-one-session enforcement (the shim is reentrant)

import { promiseFrom } from "../../std/promise.ts";
import {
  syncProtocol,
  awarenessProtocol,
  encoding,
  decoding,
  type Y,
} from "../../../vendor/yjs/yjs.mjs";
import { ensureOnline, networkState } from "../../system/yorenet.ts";
import { getTrystero } from "../../system/yorenet/internal/fabric.ts";
import { roomsWorkerTransport } from "../../system/yorenet/internal/rooms-transport.ts";
import { installPresenceProtocol } from "../../system/presence/internal/protocol.ts";
import {
  current as currentLocalIdentity,
  loadOrCreate as loadLocalIdentity,
} from "../../system/identity/internal/keys.ts";
import { identityWorkerTransport } from "../../system/identity/internal/transport.ts";
import { signRoomNonce, verifyRoomNonce, randomNonce, validChallengeNonce } from "./invite.ts";
import { flagLog } from "../../platform/perf-debug.ts";

function currentIdentity(): { signingPubkey: string; screenName: string | null } | null {
  const remote = identityWorkerTransport();
  if (remote) {
    const pub = remote.currentIdentity();
    return pub ? { signingPubkey: pub.pubkey, screenName: pub.screenName } : null;
  }
  return currentLocalIdentity();
}

async function loadIdentity(): Promise<void> {
  const remote = identityWorkerTransport();
  if (remote) {
    await remote.publicIdentity();
    return;
  }
  await loadLocalIdentity();
}

// Connection state surfaced to the app via onStatusChange:
//   'connecting'   — peer joined, no host seen yet (read-only)
//   'connected'    — a host is present (editable)
//   'disconnected' — host left or never appeared (read-only)
// The host is always 'connected'. Peers flip live as the host comes and
// goes (auto-recover); a peer that never finds a host within
// CONNECT_TIMEOUT_MS gives up to 'disconnected'.
const CONNECT_TIMEOUT_MS = 8000;

/**
 * @param {{
 *   roomId: string,
 *   password?: string,
 *   expectHostPubkey?: string,
 *   docName?: string,
 *   appId: string,
 *   role?: 'host' | 'peer',
 *   ydoc: Y.Doc,
 *   awareness: awarenessProtocol.Awareness,
 *   hooks?: {
 *     onStatusChange?: (s: { state: string, memberCount: number, role: string, hostName: string, hostDocName: string, participants: Array<{ name: string, role: string, isSelf: boolean, pubkey?: string }> }) => void,
 *     onTeardown?: () => void,
 *   },
 * }} opts
 */
export async function joinSession(opts: {
  roomId: string;
  password?: string;
  expectHostPubkey?: string;
  docName?: string;
  appId: string;
  role?: "host" | "peer";
  ydoc: Y.Doc | null | undefined;
  awareness: awarenessProtocol.Awareness | null | undefined;
  hooks?: {
    onStatusChange?: (s: {
      state: string;
      memberCount: number;
      role: string;
      hostName: string;
      hostDocName: string;
      participants: Array<{ name: string; role: string; isSelf: boolean; pubkey?: string }>;
    }) => void;
    onTeardown?: () => unknown;
  };
}) {
  const role = opts.role === "peer" ? "peer" : "host";
  const { appId, ydoc: documentInput, awareness: awarenessInput, hooks = {} } = opts;
  const expectHostPubkey = opts.expectHostPubkey || null;
  const docName = opts.docName || ""; // host's document name, shown to peers
  if (!appId || !documentInput || !awarenessInput)
    throw new Error("y-session: appId, ydoc, awareness are required");
  const ydoc = documentInput;
  const awareness = awarenessInput;
  const roomId = opts.roomId;
  if (!roomId) throw new Error("y-session: roomId is required");
  const password = opts.password || undefined;

  await loadIdentity();
  const joinedAt = performance.now();
  const trace = (event: string, detail: Record<string, unknown> = {}) => {
    flagLog("yore.yorelink.debug", "yorelink", event, {
      room: roomId.slice(0, 8),
      ms: Math.round(performance.now() - joinedAt),
      ...detail,
    });
  };
  trace("join", { role, appId });
  type SessionActionSend = (payload: unknown, target?: string) => Promise<void>;
  type SessionActionRecv = (handler: (data: unknown, peerId: string) => unknown) => void;
  interface SessionRoom {
    makeAction(name: string, binary?: boolean): [SessionActionSend, SessionActionRecv];
    onPeerJoin(fn: (peerId: string) => void): void;
    onPeerLeave(fn: (peerId: string) => void): void;
    getPeers(): Record<string, unknown> | null | undefined;
    leave(): void | Promise<void>;
  }
  const remoteRooms = roomsWorkerTransport();
  let room: SessionRoom;
  if (remoteRooms) {
    const joined = await remoteRooms.join(roomId, {
      app: appId,
      ...(password ? { password } : {}),
    });
    const native = joined.native;
    room = {
      makeAction(name, binary) {
        const [send, recv] = native.makeAction(name, binary);
        return [
          (payload, target) => Promise.resolve(send(payload, target)).then(() => undefined),
          (handler) => {
            recv((data, peerId) => {
              void handler(data, String(peerId));
            });
          },
        ];
      },
      onPeerJoin: (fn) => {
        native.onPeerJoin(fn);
      },
      onPeerLeave: (fn) => {
        native.onPeerLeave(fn);
      },
      getPeers: () => native.getPeers(),
      leave: () => {
        native.leave();
      },
    };
  } else {
    await ensureOnline();
    const trystero = getTrystero();
    const native = trystero.joinRoom({ appId, password }, roomId);
    room = {
      makeAction(name) {
        return native.makeAction(name) as [SessionActionSend, SessionActionRecv];
      },
      onPeerJoin: (fn) => {
        native.onPeerJoin(fn);
      },
      onPeerLeave: (fn) => {
        native.onPeerLeave(fn);
      },
      getPeers: () => native.getPeers(),
      leave: () => native.leave(),
    };
  }

  type Member = { pubkey: string; screenName: string; role: string; docName: string; ts: number };

  const members: Map<string, Member> = new Map(); // peerId → { pubkey, screenName, role, ts }

  let stopped = false;
  const pending = new Set<Promise<void>>();
  // Event sources have synchronous delivery. Retain sends until departure and
  // report their asynchronous failures through the same per-operation policy.
  function own(completion: Promise<void>, operation: string): void {
    const observed = completion.catch((error: unknown) => {
      console.warn(`[y-session] ${operation} failed:`, error);
    });
    pending.add(observed);
    void observed.then(() => {
      pending.delete(observed);
    });
  }
  let leaving: Promise<void> | undefined;
  let netUnsub: (() => boolean) | null = null;
  let presence: { stop: () => void } | null = null;
  let onYUpdate: ((update: Uint8Array, origin: string) => void) | null = null;
  let onAwarenessChange:
    | ((changes: { added: number[]; updated: number[]; removed: number[] }, origin: string) => void)
    | null = null;

  // Peer connection state. Host is fixed at 'connected'; peers start
  // 'connecting' and resolve once host presence is known.
  let status = role === "host" ? "connected" : "connecting";
  const setStatus = (next: typeof status) => {
    if (next !== status) trace("status", { from: status, to: next });
    status = next;
  };
  let verifiedHostName = ""; // set once the host passes the challenge/response
  let connectTimer: ReturnType<typeof setTimeout> | null = null;

  const memberCount = () => {
    // De-dupe by pubkey (a peer in two tabs = one user). +1 for self.
    const byPubkey = new Set();
    for (const m of members.values()) byPubkey.add(m.pubkey);
    return byPubkey.size + 1;
  };

  const hostPresent = () => {
    if (role === "host") return true;
    for (const m of members.values()) if (m.role === "host") return true;
    return false;
  };

  // Full participant roster for the share-info UI: self first, then each
  // remote member de-duped by pubkey (a peer in two tabs = one person).
  const participants = () => {
    const id = currentIdentity();
    const list: Array<{ name: string; role: string; isSelf: boolean; pubkey?: string }> = [
      { name: id?.screenName || "You", role, isSelf: true, pubkey: id?.signingPubkey },
    ];
    const seen = new Set();
    if (id?.signingPubkey) seen.add(id.signingPubkey);
    for (const m of members.values()) {
      if (m.pubkey && seen.has(m.pubkey)) continue;
      if (m.pubkey) seen.add(m.pubkey);
      list.push({
        name: m.screenName || "Anonymous",
        role: m.role || "peer",
        isSelf: false,
        pubkey: m.pubkey || undefined,
      });
    }
    return list;
  };

  // The (verified) host's document name, for the peer's window title.
  const hostDocName = () => {
    if (role === "host") return docName;
    for (const m of members.values()) {
      if (m.role !== "host") continue;
      if (expectHostPubkey && m.pubkey !== expectHostPubkey) continue;
      return m.docName || "";
    }
    return "";
  };

  const fireStatus = () => {
    try {
      hooks.onStatusChange?.({
        state: status,
        memberCount: memberCount(),
        role,
        hostName: verifiedHostName,
        hostDocName: hostDocName(),
        participants: participants(),
      });
    } catch (e) {
      console.error("[y-session] onStatusChange threw:", e);
    }
  };

  // Recompute peer state from membership, then notify. Host stays
  // 'connected'. Peer: host present (and verified, if an invite link was
  // used) → 'connected'; host gone after we'd connected → 'disconnected';
  // a host reappearing flips back to 'connected' (auto-recover).
  // 'connecting' holds until host appears or the connect timer gives up.
  const recomputeAndFire = () => {
    if (role === "peer") {
      const hostOk = expectHostPubkey ? hostPresent() && !!verifiedHostName : hostPresent();
      if (hostOk) setStatus("connected");
      else if (status === "connected") setStatus("disconnected");
    }
    fireStatus();
  };

  function leave() {
    if (leaving) return leaving;
    leaving = promiseFrom(() => {
      if (stopped) return;
      // Announce our departure FIRST — onAwarenessChange must still be
      // active to broadcast it. Then flip `stopped` and tear down.
      try {
        awarenessProtocol.removeAwarenessStates(awareness, [awareness.clientID], "local");
      } catch {}
      stopped = true;
      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
      if (netUnsub) {
        netUnsub();
        netUnsub = null;
      }
      if (presence) {
        presence.stop();
        presence = null;
      }
      try {
        if (onAwarenessChange) awareness.off("update", onAwarenessChange);
      } catch {}
      try {
        if (onYUpdate) ydoc.off("update", onYUpdate);
      } catch {}
      const transport = promiseFrom(() => room.leave());
      const teardown = promiseFrom(() => hooks.onTeardown?.());
      return Promise.allSettled([transport, teardown, ...pending]).then((results) => {
        const failures: unknown[] = [];
        for (const result of results)
          if (result.status === "rejected") failures.push(result.reason);
        if (failures.length === 1) throw failures[0];
        if (failures.length) throw new AggregateError(failures, "YoreLink departure failed");
      });
    });
    return leaving;
  }

  // Network drop → tear down. Skip the initial fire (prev === undefined).
  netUnsub = networkState.on((next: string, prev: string | undefined) => {
    if (prev === undefined) return;
    if (prev === "online" && next !== "online") own(leave(), "network departure");
  });

  // ── Sync ─────────────────────────────────────────────────────────────
  // Canonical y-protocols/sync envelope on a single channel. Each
  // payload is a Uint8Array whose first byte is the y-protocols message
  // type (step1 = state vector, step2 = response diff, update = post-
  // handshake update). syncProtocol.writeSyncStep1/2/Update + lib0/
  // encoding produce the bytes; syncProtocol.readSyncMessage consumes
  // them. Same envelope every y-websocket / y-webrtc connector uses.
  const [sendSync, recvSync] = room.makeAction("y-sync", true);
  let firstSync = true;

  /** @type {Set<string>} */
  const syncStep1SentTo: Set<string> = new Set();

  function sendSyncStep1To(peerId: string) {
    if (stopped) return;
    try {
      const enc = encoding.createEncoder();
      syncProtocol.writeSyncStep1(enc, ydoc);
      own(sendSync(encoding.toUint8Array(enc), peerId), "writeSyncStep1");
      syncStep1SentTo.add(peerId);
    } catch (e) {
      console.warn("[y-session] writeSyncStep1 failed:", e);
    }
  }

  recvSync((bytes, peerId) => {
    if (stopped || !(bytes instanceof Uint8Array)) return;
    if (firstSync) {
      firstSync = false;
      trace("first-sync", { peerId, type: bytes[0], bytes: bytes.byteLength });
    }
    try {
      const decoder = decoding.createDecoder(bytes);
      const replyEnc = encoding.createEncoder();
      // readSyncMessage dispatches by message type:
      //   step1 → writes step2 into replyEnc
      //   step2 / update → applies to ydoc (with the 'remote' origin we
      //                    pass below), writes nothing
      // We also want to send our own step1 on first contact so peers
      // can reply with what we don't have.
      const messageType = syncProtocol.readSyncMessage(decoder, replyEnc, ydoc, "remote");
      if (encoding.length(replyEnc) > 0) {
        own(sendSync(encoding.toUint8Array(replyEnc), peerId), "readSyncMessage reply");
      }
      if (!syncStep1SentTo.has(peerId)) sendSyncStep1To(peerId);
      void messageType; // suppress unused-var lint if any
    } catch (e) {
      console.warn("[y-session] readSyncMessage failed:", e);
    }
  });

  // Broadcast every local update. origin === 'remote' updates came in
  // via readSyncMessage above; don't echo them back.
  onYUpdate = (update: Uint8Array, origin: string) => {
    if (stopped) return;
    if (origin === "remote") return;
    try {
      const enc = encoding.createEncoder();
      syncProtocol.writeUpdate(enc, update);
      own(sendSync(encoding.toUint8Array(enc)), "writeUpdate");
    } catch (e) {
      console.warn("[y-session] writeUpdate failed:", e);
    }
  };
  ydoc.on("update", onYUpdate);

  // On peer-join, kick the handshake.
  room.onPeerJoin((peerId: string) => {
    if (stopped) return;
    trace("peer-join", { peerId });
    sendSyncStep1To(peerId);
  });

  // On peer-leave, clear the step1-sent tracking so a reconnecting
  // peer re-handshakes cleanly.
  room.onPeerLeave((peerId: string) => {
    trace("peer-leave", { peerId });
    syncStep1SentTo.delete(peerId);
  });

  // ── Awareness ───────────────────────────────────────────────────────
  // y-protocols/awareness produces a Uint8Array via encodeAwarenessUpdate.
  // Pass it as the TOP-LEVEL payload to sendAware (NOT wrapped in an
  // object) — same Trystero binary-only-at-top-level rule as the sync
  // channel above.
  const [sendAware, recvAware] = room.makeAction("y-aware", true);

  onAwarenessChange = (
    changes: { added: number[]; updated: number[]; removed: number[] },
    origin: string,
  ) => {
    if (stopped) return;
    if (origin === "remote") return; // don't echo remote-driven changes
    const changedClients = changes.added.concat(changes.updated).concat(changes.removed);
    if (changedClients.length === 0) return;
    try {
      const update = awarenessProtocol.encodeAwarenessUpdate(awareness, changedClients);
      own(sendAware(update), "awareness broadcast");
    } catch (e) {
      console.warn("[y-session] awareness broadcast failed:", e);
    }
  };
  awareness.on("update", onAwarenessChange);

  recvAware((msg) => {
    if (stopped || !(msg instanceof Uint8Array)) return;
    try {
      awarenessProtocol.applyAwarenessUpdate(awareness, msg, "remote");
    } catch (e) {
      console.warn("[y-session] applyAwarenessUpdate failed:", e);
    }
  });

  // On peer-join, send our current awareness so the new peer sees us
  // without waiting for our next setLocalState call.
  room.onPeerJoin((peerId: string) => {
    if (stopped) return;
    const localId = awareness.clientID;
    try {
      const update = awarenessProtocol.encodeAwarenessUpdate(awareness, [localId]);
      own(sendAware(update, peerId), "initial awareness send");
    } catch (e) {
      console.warn("[y-session] initial awareness send failed:", e);
    }
  });

  // ── Presence (member list) ──────────────────────────────────────────
  // Distinct from awareness — this drives the chrome's "Editing: Alice"
  // badge, not in-text cursors. Same shape Paint has always used.
  presence = installPresenceProtocol(room, {
    action: "presence",
    build: () => {
      const id = currentIdentity();
      if (!id) return null;
      return {
        pubkey: id.signingPubkey,
        screenName: id.screenName,
        role,
        docName,
        ts: Date.now(),
      };
    },
    recv: (raw: unknown, peerId: string) => {
      if (typeof raw !== "object" || raw === null) return;
      const payload: Record<string, unknown> = raw as Record<string, unknown>;
      if (typeof payload.pubkey !== "string" || !payload.pubkey) return;
      trace("presence", { peerId, role: payload.role, pubkey: payload.pubkey.slice(0, 8) });
      members.set(peerId, {
        pubkey: payload.pubkey,
        screenName: typeof payload.screenName === "string" ? payload.screenName : "",
        role: payload.role === "host" ? "host" : "peer",
        docName: typeof payload.docName === "string" ? payload.docName : "",
        ts: typeof payload.ts === "number" && payload.ts ? payload.ts : Date.now(),
      });
      recomputeAndFire();
      maybeChallengeHost(peerId, members.get(peerId));
    },
  });

  room.onPeerLeave((peerId: string) => {
    challenges.delete(peerId);
    const wasHost = members.get(peerId)?.role === "host";
    if (members.delete(peerId)) {
      if (wasHost) verifiedHostName = ""; // force re-verify if a host reconnects
      recomputeAndFire();
    }
  });

  // ── Host verification (peer challenges, host signs) ───────────────────
  // Only engaged when a peer was given the host's expected pubkey via the
  // invite link. Defeats a fellow secret-holder spoofing the host: the
  // signature is over a fresh nonce, so it can't be replayed.
  const [sendChal, recvChal] = room.makeAction("hv-chal"); // peer → host: { nonce }
  const [sendResp, recvResp] = room.makeAction("hv-resp", true); // host → peer: sig bytes (top-level)
  const challenges: Map<string, string> = new Map(); // peerId → nonce we sent them

  if (role === "host") {
    recvChal(async (msg, peerId) => {
      if (stopped || !msg || typeof msg !== "object") return;
      const nonce = (msg as { nonce?: unknown }).nonce;
      if (!validChallengeNonce(nonce)) {
        trace("challenge-refused", { peerId });
        return;
      }
      const id = currentIdentity();
      if (!id) return;
      try {
        const sig = await signRoomNonce(id.signingPubkey, roomId, nonce);
        await sendResp(sig, peerId);
      } catch (e) {
        console.warn("[y-session] sign challenge failed:", e);
      }
    });
  }

  if (role === "peer" && expectHostPubkey) {
    recvResp(async (sig, peerId) => {
      if (stopped || !(sig instanceof Uint8Array)) return;
      const nonce = challenges.get(peerId);
      const m = members.get(peerId);
      if (!nonce || !m || m.role !== "host") return;
      if (m.pubkey !== expectHostPubkey) return;
      const ok = await verifyRoomNonce(expectHostPubkey, roomId, nonce, sig as BufferSource);
      if (ok) {
        trace("verify-ok", { peerId });
        verifiedHostName = m.screenName || "";
        recomputeAndFire();
      } else trace("verify-failed", { peerId });
    });
  }

  // Challenge any host we learn about (called from the presence recv handler).
  function maybeChallengeHost(peerId: string, m: Member | undefined) {
    if (role !== "peer" || !expectHostPubkey) return;
    if (!m || m.role !== "host" || challenges.has(peerId)) return;
    const nonce = randomNonce();
    challenges.set(peerId, nonce);
    try {
      own(sendChal({ nonce }, peerId), "challenge send");
      trace("challenge-sent", { peerId });
    } catch {}
  }

  // A peer that never sees a host gives up 'connecting' → 'disconnected'.
  if (role === "peer") {
    connectTimer = setTimeout(() => {
      connectTimer = null;
      trace("connect-timer-fired", { status });
      if (!stopped && status === "connecting") {
        setStatus("disconnected");
        fireStatus();
      }
    }, CONNECT_TIMEOUT_MS);
  }

  // Initial fire so the app's chrome shows state immediately.
  fireStatus();

  return { leave };
}
