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
//
// Whoever holds the link may be in the session and edit it. A guest reads only
// until the host is there and its document has come. Who somebody is
// says their proof on this very connection (yorenet/internal/peer-proof.ts):
// a guest has found the host only once it is proven to have the invite's key,
// and nobody is listed under a key they have not proven.

import { shownName } from "../../std/shown-name.ts";
import { promiseFrom } from "../../std/promise.ts";
import { withinTime } from "../../std/internal/time-limit.ts";
import {
  syncProtocol,
  awarenessProtocol,
  encoding,
  decoding,
  Y,
} from "../../../vendor/yjs/yjs.mjs";
import { ensureOnline, networkState } from "../../system/yorenet.ts";
import { getTrystero } from "../../system/yorenet/internal/fabric.ts";
import { proofOf, UNPROVEN, type RoomProof } from "../../system/yorenet/internal/peer-proof.ts";
import { roomsWorkerTransport } from "../../system/yorenet/internal/rooms-transport.ts";
import { installPresenceProtocol } from "../../system/presence/internal/protocol.ts";
import {
  current as currentLocalIdentity,
  loadOrCreate as loadLocalIdentity,
} from "../../system/identity/internal/keys.ts";
import { identityWorkerTransport } from "../../system/identity/internal/transport.ts";
import { signRoomNonce, validChallengeNonce } from "./invite.ts";
import type { LinkParticipant } from "./internal/session-link.ts";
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
//   'connecting'   — peer joined, no host seen yet, or not its document (read-only)
//   'connected'    — a host is present and its document is here (editable)
//   'disconnected' — host left or never appeared (read-only)
// The host is always 'connected'. Peers flip live as the host comes and
// goes (auto-recover); a peer that never finds a host within
// CONNECT_TIMEOUT_MS gives up to 'disconnected'.
const CONNECT_TIMEOUT_MS = 8000;
/** How long a guest waits for the host's document before it asks again: longer
 *  each time, up to the last. An answer is lost when the line stalls for ten
 *  seconds. */
const ASK_AGAIN_MS = 15_000;
const LAST_ASK_AGAIN_MS = 60_000;

/** How long a room may take to let go: whoever leaves it closes a window or
 *  quits, and it gets nothing from here any more. */
const LEAVE_ROOM_MS = 5000;

async function leaveRoom(room: { leave(): void | Promise<void> }): Promise<void> {
  const late = new Error("The room did not let go in time");
  try {
    await withinTime(() => promiseFrom(() => room.leave()), {
      ms: LEAVE_ROOM_MS,
      late: () => late,
      discard: () => {},
    });
  } catch (error) {
    if (error !== late) throw error;
    console.warn("[yorelink] left all the same:", late);
  }
}

/** Why a host that is there is not taken for the one of the invite. */
const HOST_PROBLEM = {
  old: "The host needs a newer Yore.",
  failed: "The host is unverified. You can only read.",
} as const;

/** A copy of `ydoc` that takes each change from somebody else first. */
function trialOf(ydoc: Y.Doc, accepts: (copy: Y.Doc) => boolean) {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(ydoc));
  const follow = (update: Uint8Array, origin: unknown) => {
    if (origin !== "remote") Y.applyUpdate(copy, update);
  };
  ydoc.on("update", follow);
  return {
    accepts(message: Uint8Array): boolean {
      // A request for what is missing changes nothing.
      if (message[0] === syncProtocol.messageYjsSyncStep1) return true;
      syncProtocol.readSyncMessage(
        decoding.createDecoder(message),
        encoding.createEncoder(),
        copy,
        "remote",
      );
      return accepts(copy);
    },
    stop() {
      ydoc.off("update", follow);
      copy.destroy();
    },
  };
}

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
 *   accepts?: (copy: Y.Doc) => boolean,
 *   hooks?: {
 *     onStatusChange?: (s: { state: string, memberCount: number, role: string, hostName: string, hostDocName: string, hostProblem: string, participants: LinkParticipant[] }) => void,
 *     onTeardown?: (reason?: "refused") => void,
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
  /** Whether the app can hold the document as somebody else's change would
   *  leave it. It is asked of a copy, before the change is in `ydoc`. On false
   *  `ydoc` stays as it was and the session ends. */
  accepts?: (copy: Y.Doc) => boolean;
  hooks?: {
    onStatusChange?: (s: {
      state: string;
      memberCount: number;
      role: string;
      hostName: string;
      hostDocName: string;
      hostProblem: string;
      participants: LinkParticipant[];
    }) => void;
    /** The session is over; "refused" when `accepts` said no. */
    onTeardown?: (reason?: "refused") => unknown;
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
  let proof: RoomProof;
  const identity = {
    app: appId,
    room: roomId,
    key: () => {
      const key = currentIdentity()?.signingPubkey;
      return key ? Promise.resolve(key) : Promise.reject(new Error("no identity"));
    },
  };
  if (remoteRooms) {
    const joined = await remoteRooms.join(roomId, {
      app: appId,
      ...(password ? { password } : {}),
    });
    const native = joined.native;
    proof = proofOf(native, identity);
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
    proof = proofOf(native, identity);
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
  let refused = false;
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
  let connectTimer: ReturnType<typeof setTimeout> | null = null;

  /** The member is proven to have the key it says. */
  const isProven = (peerId: string, m: Member) => proof.keyOf(peerId) === m.pubkey;

  /** Who has sent all that they have of the document. */
  const documentsFrom = new Set<string>();
  /** The host's document is here. It stays, also while the host is gone. */
  let hasDocument = false;
  let askTimer: ReturnType<typeof setTimeout> | null = null;

  /** The members that say they are the host an invite names. */
  const saidHosts = () =>
    [...members].filter(
      ([, m]) => m.role === "host" && (!expectHostPubkey || m.pubkey === expectHostPubkey),
    );

  /** The host in each of its connections, proven when an invite says who it is. */
  const hosts = () => saidHosts().filter(([peerId, m]) => !expectHostPubkey || isProven(peerId, m));
  const foundHost = (): Member | null => hosts()[0]?.[1] ?? null;

  /** What to say of a host that is there and has not proven to be it. */
  const hostProblem = (): string => {
    if (role === "host" || !expectHostPubkey || foundHost()) return "";
    const standings = saidHosts().map(([peerId]) => proof.standing(peerId));
    if (!standings.length || standings.includes("waiting")) return "";
    return HOST_PROBLEM[standings.includes("old") ? "old" : "failed"];
  };

  // Full participant roster for the share-info UI: self first, then each
  // remote member de-duped by pubkey (a peer in two tabs = one person).
  // Somebody unproven never stands in for the one whose key they name.
  const participants = () => {
    const id = currentIdentity();
    const list: LinkParticipant[] = [
      { name: id?.screenName || "You", role, isSelf: true, pubkey: id?.signingPubkey },
    ];
    const seen = new Set([id?.signingPubkey]);
    const unproven = new Set<string>();
    for (const [peerId, m] of members) {
      if (!isProven(peerId, m) || seen.has(m.pubkey)) continue;
      seen.add(m.pubkey);
      list.push({
        name: m.screenName || "Anonymous",
        role: m.role,
        isSelf: false,
        pubkey: m.pubkey,
      });
    }
    for (const [peerId, m] of members) {
      if (isProven(peerId, m) || unproven.has(m.pubkey)) continue;
      unproven.add(m.pubkey);
      const standing = proof.standing(peerId);
      list.push({
        name: m.screenName || "Anonymous",
        role: m.role,
        isSelf: false,
        ...(standing === "waiting"
          ? {}
          : { unproven: UNPROVEN[standing === "old" ? "old" : "failed"].label }),
      });
    }
    return list;
  };

  // The host's document name, for the peer's window title.
  const hostDocName = () => (role === "host" ? docName : (foundHost()?.docName ?? ""));

  const fireStatus = () => {
    const list = participants();
    try {
      hooks.onStatusChange?.({
        state: status,
        memberCount: list.length,
        role,
        hostName: expectHostPubkey && role === "peer" ? (foundHost()?.screenName ?? "") : "",
        hostDocName: hostDocName(),
        hostProblem: hostProblem(),
        participants: list,
      });
    } catch (e) {
      console.error("[y-session] onStatusChange threw:", e);
    }
  };

  /** Asks the host for its document again after `wait`, and then again, until
   *  `stopAsking`. */
  const askAgainIn = (wait: number): ReturnType<typeof setTimeout> =>
    setTimeout(() => {
      trace("ask-again", { waited: wait });
      for (const [peerId] of hosts()) sendSyncStep1To(peerId);
      askTimer = askAgainIn(Math.min(wait * 2, LAST_ASK_AGAIN_MS));
    }, wait);

  const stopAsking = () => {
    if (askTimer) clearTimeout(askTimer);
    askTimer = null;
  };

  // Recompute peer state from membership, then notify. Host stays
  // 'connected'. Peer: host present (and proven, if an invite link was
  // used) and its document here → 'connected'; host gone after we'd connected,
  // or there and not proven → 'disconnected'; a host reappearing flips back to
  // 'connected' (auto-recover). 'connecting' holds until the host's document is
  // here, or until there has been time enough and nobody (or nobody any more)
  // says to be the host. What is written into a document that has not come yet
  // would be lost, or stand beside the host's.
  let timeIsUp = false;
  const recomputeAndFire = () => {
    if (role === "peer") {
      const there = hosts();
      hasDocument ||= there.some(([peerId]) => documentsFrom.has(peerId));
      if (there.length && !hasDocument && !stopped) askTimer ??= askAgainIn(ASK_AGAIN_MS);
      else stopAsking();
      if (there.length) setStatus(hasDocument ? "connected" : "connecting");
      else if (
        status === "connected" ||
        hostProblem() ||
        // Whoever says to be the host has their own time to prove it.
        (timeIsUp && !saidHosts().length)
      )
        setStatus("disconnected");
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
      stopAsking();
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
      trial?.stop();
      proof.stop();
      const transport = leaveRoom(room);
      const teardown = promiseFrom(() => hooks.onTeardown?.(refused ? "refused" : undefined));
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

  const trial = opts.accepts ? trialOf(ydoc, opts.accepts) : null;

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
  /** Answers that are still going out, by who asked. Whoever asks again then
   *  has the document on its way, and what changed since follows it. */
  const answering = new Map<string, Promise<void>>();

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
      if (trial && !trial.accepts(bytes)) {
        trace("refused", { peerId, bytes: bytes.byteLength });
        refused = true;
        own(leave(), "departure after a refused change");
        return;
      }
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
        if (!answering.has(peerId)) {
          const answer: Promise<void> = sendSync(encoding.toUint8Array(replyEnc), peerId).finally(
            () => {
              if (answering.get(peerId) === answer) answering.delete(peerId);
            },
          );
          answering.set(peerId, answer);
          own(answer, "readSyncMessage reply");
        }
      }
      if (!syncStep1SentTo.has(peerId)) sendSyncStep1To(peerId);
      if (messageType === syncProtocol.messageYjsSyncStep2 && !documentsFrom.has(peerId)) {
        trace("document", { peerId, bytes: bytes.byteLength });
        documentsFrom.add(peerId);
        if (role === "peer" && !hasDocument) recomputeAndFire();
      }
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
    answering.delete(peerId);
    documentsFrom.delete(peerId);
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
        screenName: typeof payload.screenName === "string" ? shownName(payload.screenName) : "",
        role: payload.role === "host" ? "host" : "peer",
        docName: typeof payload.docName === "string" ? payload.docName : "",
        ts: typeof payload.ts === "number" && payload.ts ? payload.ts : Date.now(),
      });
      proof.ask(peerId, payload.pubkey);
      recomputeAndFire();
    },
  });

  room.onPeerLeave((peerId: string) => {
    if (members.delete(peerId)) recomputeAndFire();
  });
  proof.onChange((peerId) => {
    if (stopped || !members.has(peerId)) return;
    trace("proof", { peerId, standing: proof.standing(peerId) });
    recomputeAndFire();
  });

  // ── Host verification of earlier versions ─────────────────────────────
  // A guest from before the proofs asks its host to sign a nonce, and stays
  // read only without. It is answered; nothing here relies on it.
  if (role === "host") {
    const [, recvChal] = room.makeAction("hv-chal"); // peer → host: { nonce }
    const [sendResp] = room.makeAction("hv-resp", true); // host → peer: sig bytes (top-level)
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

  // A peer that never sees a host gives up 'connecting' → 'disconnected'.
  if (role === "peer") {
    connectTimer = setTimeout(() => {
      connectTimer = null;
      trace("connect-timer-fired", { status });
      timeIsUp = true;
      if (!stopped && status === "connecting") recomputeAndFire();
    }, CONNECT_TIMEOUT_MS);
  }

  // Initial fire so the app's chrome shows state immediately.
  fireStatus();

  return { leave };
}
