// The chat-room coordinator (hoisted from Buzz: every program's rooms are
// the service's). A "room" is keyed by slug. We own its Trystero room
// handle (via the lobby's joinChatRoom), the member roster (live
// presence within the room), the latest topic, room-meta (founder + ops),
// password (for private rooms), and an event bus for the view layer.

import { joinChatRoom, leaveChatRoom } from "./room-transport.ts";
import { verify, newMsgId } from "./protocol.ts";
import type { Signed } from "./protocol.ts";
import {
  outgoingMessageStyle,
  sanitizeMessageBody,
  type MessageBody,
  type MessageStyle,
} from "../message.ts";
import { currentIdentity } from "../../../system/identity.ts";
import { addMessage, messagesFor, getRoomMeta, setRoomMeta } from "./storage.ts";
import { passwordKey, encryptWithKey, decryptWithKey, signAsMe } from "./protocol.ts";
import { createRoomProof, verifyRoomProof } from "../../../system/chat-proof.ts";
import { verifyProof, type SignedProof } from "../../../system/proof.ts";
import type { InvitePayload } from "./protocol.ts";
import { isCurated, curatedOwner } from "./curated-rooms.ts";
import { setRoomList } from "../../../system/presence.ts";
import { messageDing } from "./sounds.ts";
import { installPresenceProtocol } from "../../../system/presence/internal/protocol.ts";
import { emit as busEmit, on as busOn } from "../../../system/bus.ts";
import { proxyPeerIdFor } from "../../../system/presence.ts";
import {
  TOPIC_PROXY_ROOM_CHAT,
  TOPIC_PROXY_ROOM_PRESENCE,
  deliverLocalRoomChatToGuests,
  listGuestIdentitiesInRoom,
} from "../../../system/chat-proxy/internal/chat-bridge.ts";
import { slugifyRoomName } from "./room-name.ts";

type RoomMeta = {
  founderPubkey: string | null;
  ops: string[];
  createdTs: number | null;
  isCurated: boolean;
  isPrivate: boolean;
  latestTopic: string | null;
  mutedPubkeys: string[];
};

export type RoomMember = { pubkey: string; screenName: string; ts: number };

export type RoomEventData = {
  kind?: string;
  pubkey?: string;
  screenName?: string;
  fromPubkey?: string;
  body?: MessageBody;
  ts?: number;
  msgId?: string;
  text?: string;
  fromSelf?: boolean;
  local?: boolean;
  setterPubkey?: string;
  targetPubkey?: string;
  reason?: string;
  signerPubkey?: string;
  proof?: SignedProof;
};

type RoomListener = (event: string, data: RoomEventData) => void;

type RoomActions = {
  sendChat: (payload: unknown) => Promise<void>;
  recvChat: (fn: (payload: unknown, peerId: string) => void) => void;
  sendPresence: (payload: unknown) => Promise<void>;
  recvPresence: (fn: (payload: unknown, peerId: string) => void) => void;
  sendTopic: (payload: unknown) => Promise<void>;
  recvTopic: (fn: (payload: unknown) => void) => void;
  sendKick: (payload: unknown) => Promise<void>;
  recvKick: (fn: (payload: unknown) => void) => void;
  sendBackfillReq: (payload: unknown) => Promise<void>;
  recvBackfillReq: (fn: (payload: unknown, peerId: string) => void) => void;
  sendBackfillResp: (payload: unknown, target: string) => Promise<void>;
  recvBackfillResp: (fn: (payload: unknown, peerId: string) => void) => void;
  sendRoomMeta: (payload: unknown) => Promise<void>;
  recvRoomMeta: (fn: (payload: unknown) => void) => void;
};

type RoomEntry = {
  slug: string;
  room: {
    makeAction: (action: string) => readonly unknown[];
    onPeerJoin: (fn: (peerId: string) => void) => void;
    onPeerLeave: (fn: (peerId: string) => void) => void;
  };
  actions: RoomActions;
};

type RoomState = {
  slug: string;
  entry: RoomEntry;
  meta: RoomMeta;
  password: string | null;
  members: Map<string, RoomMember>;
  listeners: Set<RoomListener>;
  pendingFounderClaim: { founderPubkey: string; createdTs: number } | null;
  receivedAnyBackfill: boolean;
  presence?: { stop: () => void } | null;
};

// ── wire message shapes ─────────────────────────────────────────────────
// These are room-local wire payloads (distinct from sdk/net/chat/internal/protocol.ts's
// lobby-level PresencePayload/ImPayload/etc — rooms.ts's own presence/chat/
// topic/kick/backfill/room-meta actions have no canonical home there), but
// share protocol.ts's `Signed<T>` envelope shape.

type RoomPresenceInner = { pubkey: string; screenName: string; ts: number; leaving?: boolean };
type RoomPresencePayload = Signed<RoomPresenceInner>;

type RoomChatInner = {
  msgId: string;
  fromPubkey: string;
  screenName: string;
  body: MessageBody;
  ts: number;
  proofVersion?: number;
};
type RoomChatPayload = Signed<RoomChatInner> & { proof?: SignedProof };

type RoomTopicInner = { text: string; ts: number; setterPubkey: string };
type RoomTopicPayload = Signed<RoomTopicInner>;

type RoomKickInner = { targetPubkey: string; reason: string; ts: number; signerPubkey: string };
type RoomKickPayload = Signed<RoomKickInner>;

type RoomBackfillReqInner = { sinceTs: number; requesterPubkey: string; ts: number };
type RoomBackfillReqPayload = Signed<RoomBackfillReqInner>;

type RoomBackfillRespPayload = {
  messages: (RoomChatInner & { proof?: SignedProof })[];
  roomMeta: { founderPubkey: string; ops: string[]; createdTs: number | null } | null;
  topic: string | null;
  ts: number;
};

type RoomMetaInner = { founderPubkey: string; ops: string[]; createdTs: number };
type RoomMetaPayload = Signed<RoomMetaInner>;

const rooms = new Map<string, RoomState>(); // slug -> RoomState

function scopeFor(slug: string) {
  return "room:" + slug;
}

async function loadOrCreateMeta(slug: string): Promise<RoomMeta> {
  let meta = await getRoomMeta<RoomMeta>(slug);
  if (!meta) {
    meta = {
      founderPubkey: null,
      ops: [],
      createdTs: null,
      isCurated: isCurated("#" + slug.replace(/^#?/, "")) || isCurated(slug),
      isPrivate: false,
      latestTopic: null,
      mutedPubkeys: [],
    };
    if (meta.isCurated) {
      const owner = curatedOwner("#" + slug.replace(/^#?/, "")) || curatedOwner(slug);
      meta.founderPubkey = owner;
      meta.ops = owner ? [owner] : [];
      meta.createdTs = 0;
    }
  }
  return meta;
}

function isOwnerOrOp(meta: RoomMeta | null | undefined, pubkey: string) {
  if (!meta) return false;
  if (meta.founderPubkey === pubkey) return true;
  return (meta.ops || []).includes(pubkey);
}

async function tryDecryptRoomMsg(state: RoomState, payload: InvitePayload): Promise<unknown> {
  if (!state.password) return null;
  const key = await passwordKey(state.password, state.slug);
  try {
    return await decryptWithKey(payload, key);
  } catch {
    return null;
  }
}

// Mirror inbound room events onto the system bus as the script-public
// topics declared in manifest.js (`events:` → buzz.text / buzz.join /
// buzz.part). Buzz scripts (and droplets) subscribe via Bus.on; the
// manifest declaration makes the topics app-owned so scripts can't
// forge them with Bus.emit. Returns null for events that shouldn't
// reach scripts.
function busEventFor(slug: string, event: string, data: RoomEventData) {
  if (event === "message") {
    // Own outbound messages also emit "message" with fromSelf: true —
    // skip those so a Chat.on("text") { Chat.msg(...) } handler can't
    // trivially infinite-loop on itself. Matches mIRC convention.
    if (data?.fromSelf) return null;
    return {
      topic: data?.body?.action ? "buzz.action" : "buzz.text",
      payload: { chan: slug, nick: data?.screenName ?? "", text: data?.body?.text ?? "" },
    };
  }
  if (event === "system" && data?.kind === "joined") {
    return { topic: "buzz.join", payload: { chan: slug, nick: data?.screenName ?? "", text: "" } };
  }
  if (event === "system" && data?.kind === "left") {
    return { topic: "buzz.part", payload: { chan: slug, nick: data?.screenName ?? "", text: "" } };
  }
  return null;
}

function emit(state: RoomState, event: string, data: RoomEventData = {}) {
  const busEvt = busEventFor(state.slug, event, data);
  if (busEvt) busEmit(busEvt.topic, busEvt.payload);
  for (const fn of state.listeners) {
    try {
      fn(event, data);
    } catch (e) {
      console.error("[room] listener:", e);
    }
  }
}

export function onRoomEvent(slug: string, fn: (event: string, data: RoomEventData) => void) {
  const state = rooms.get(slug);
  if (!state) return () => {};
  state.listeners.add(fn);
  return () => state.listeners.delete(fn);
}

export function roomMembers(slug: string): RoomMember[] {
  const state = rooms.get(slug);
  if (!state) return [];
  return [...state.members.values()];
}

export function roomTopic(slug: string) {
  const state = rooms.get(slug);
  return state?.meta?.latestTopic || null;
}

export function roomMeta(slug: string) {
  const state = rooms.get(slug);
  return state?.meta || null;
}

export function isInRoom(slug: string) {
  return rooms.has(slug);
}

export async function joinRoom(slug: string, password: string | null = null) {
  slug = slug.startsWith("#") ? slug : slugifyRoomName(slug);
  ensureProxyBusWired();
  if (rooms.has(slug)) {
    for (const g of listGuestIdentitiesInRoom(slug)) {
      ingestProxyRoomPresence(slug, g);
    }
    return rooms.get(slug);
  }

  const entry = await joinChatRoom(slug);
  const meta = await loadOrCreateMeta(slug);

  const state: RoomState = {
    slug,
    entry,
    meta,
    password,
    members: new Map(), // peerId -> { pubkey, screenName, ts }
    listeners: new Set(),
    pendingFounderClaim: null,
    receivedAnyBackfill: false,
  };
  rooms.set(slug, state);
  await wireActions(state);
  setRoomList([...rooms.keys()]);

  // IRC/OSCAR guests already in this room (joined before the Buzz window).
  for (const g of listGuestIdentitiesInRoom(slug)) {
    ingestProxyRoomPresence(slug, g);
  }

  // Install the shared presence protocol: targeted hello on each
  // peer-join (so freshly-joined peers see us within ms), retry
  // broadcasts as a safety net, and a heartbeat backstop. recv is
  // wired by wireActions above through entry.actions.recvPresence,
  // so we just provide build.
  state.presence = installPresenceProtocol(state.entry.room, {
    action: "presence",
    build: async () => {
      const id = currentIdentity()!;
      const payload = {
        pubkey: id.pubkey,
        screenName: id.screenName,
        ts: Date.now(),
      };
      const sig = await signAsMe(payload);
      return { ...payload, sig };
    },
  });

  // Request backfill from anyone already in the room.
  await requestBackfill(state);

  // After a 3-second grace window, if nobody answered with a room-meta,
  // claim founder ourselves (for non-curated rooms).
  if (!meta.isCurated && !meta.founderPubkey) {
    setTimeout(() => maybeClaimFounder(state), 3000);
  }

  return state;
}

export async function leaveRoom(slug: string) {
  const state = rooms.get(slug);
  if (!state) return;
  // Goodbye presence (best-effort) — the leaving=true variant carries
  // an extra `leaving` field that the helper's build() doesn't produce,
  // so we send it directly through the entry actions one more time.
  await broadcastRoomPresence(state, true);
  if (state.presence) {
    state.presence.stop();
    state.presence = null;
  }
  leaveChatRoom(slug);
  rooms.delete(slug);
  setRoomList([...rooms.keys()]);
}

async function broadcastRoomPresence(state: RoomState, leaving = false) {
  const id = currentIdentity()!;
  const payload = {
    pubkey: id.pubkey,
    screenName: id.screenName,
    ts: Date.now(),
    leaving: leaving || undefined,
  };
  const sig = await signAsMe(payload);
  try {
    await state.entry.actions.sendPresence({ ...payload, sig });
  } catch {}
}

async function requestBackfill(state: RoomState) {
  const id = currentIdentity()!;
  const sc = scopeFor(state.slug);
  const msgs = await messagesFor(sc, { limit: 1 });
  const sinceTs = msgs.length > 0 ? msgs[msgs.length - 1].ts : 0;
  const payload = { sinceTs, requesterPubkey: id.pubkey, ts: Date.now() };
  const sig = await signAsMe(payload);
  try {
    await state.entry.actions.sendBackfillReq({ ...payload, sig });
  } catch {}
}

async function maybeClaimFounder(state: RoomState) {
  if (state.meta.founderPubkey) return; // somebody answered
  const id = currentIdentity()!;
  const payload = {
    founderPubkey: id.pubkey,
    ops: [id.pubkey],
    createdTs: Date.now(),
  };
  const sig = await signAsMe(payload);
  const rec = { ...payload, sig };
  state.meta = { ...state.meta, ...payload };
  await setRoomMeta(state.slug, state.meta);
  try {
    await state.entry.actions.sendRoomMeta(rec);
  } catch {}
  emit(state, "meta");
}

async function handlePresence(state: RoomState, payload: unknown, peerId: string) {
  if (!payload || typeof payload !== "object") return;
  const { sig, ...rest } = payload as Partial<RoomPresencePayload>;
  if (!sig || !rest.pubkey) return;
  // Trusted-shape cast: sig + pubkey presence has been checked above and
  // the signature is verified next — same trust boundary the old `any`-
  // typed payload implicitly relied on, just made explicit.
  const inner = rest as RoomPresenceInner;
  const ok = await verify(inner, sig, inner.pubkey);
  if (!ok) return;
  // Already-known check: same pubkey could have a different peer-id
  // (same user, two tabs) — only emit a 'joined' system row when the
  // pubkey is truly new to us in this room.
  const knownPubkey = [...state.members.values()].some((m) => m.pubkey === inner.pubkey);
  if (inner.leaving) {
    const prev = state.members.get(peerId);
    state.members.delete(peerId);
    const stillHere = [...state.members.values()].some((m) => m.pubkey === inner.pubkey);
    if (prev && !stillHere) {
      emit(state, "system", { kind: "left", pubkey: inner.pubkey, screenName: prev.screenName });
    }
  } else {
    state.members.set(peerId, {
      pubkey: inner.pubkey,
      screenName: inner.screenName,
      ts: inner.ts,
    });
    if (!knownPubkey) {
      emit(state, "system", { kind: "joined", pubkey: inner.pubkey, screenName: inner.screenName });
    }
  }
  emit(state, "members");
}

async function handleChat(state: RoomState, payload: unknown, _peerId: string) {
  if (!payload || typeof payload !== "object") return;
  // Private rooms wrap inside encrypted envelope, but the outer envelope
  // is still signed.
  let plain: unknown = payload;
  if (state.password && "iv" in payload) {
    const decrypted = await tryDecryptRoomMsg(state, payload as InvitePayload);
    if (!decrypted || typeof decrypted !== "object") return; // can't decrypt
    plain = decrypted;
  }
  const { sig, proof, ...rest } = plain as Partial<RoomChatPayload>;
  if (!sig || !rest.fromPubkey) return;
  const inner = rest as RoomChatInner;
  const ok = await verify(inner, sig, inner.fromPubkey);
  if (!ok) return;
  if ((inner.proofVersion === 1) !== !!proof) return;
  if (proof && !(await verifyRoomProof(proof, state.slug, inner))) return;
  // Honor mute list.
  if ((state.meta.mutedPubkeys || []).includes(inner.fromPubkey)) return;

  await ingestRoomChat(state, inner, proof);
}

/** Persist + emit a room chat line (shared by wire recv and proxy ingest).
 *  The body is sanitized here, AFTER the caller verified the signature over
 *  the bytes the peer sent: unknown keys and malformed style values are
 *  dropped, and the text still shows. */
async function ingestRoomChat(
  state: RoomState,
  inner: RoomChatInner,
  proof?: SignedProof,
): Promise<void> {
  if ((state.meta.mutedPubkeys || []).includes(inner.fromPubkey)) return;
  const body = sanitizeMessageBody(inner.body);
  const sc = scopeFor(state.slug);
  await addMessage(sc, inner.ts, {
    msgId: inner.msgId,
    direction: "in",
    fromPubkey: inner.fromPubkey,
    body,
    screenName: inner.screenName,
    proof,
  });
  emit(state, "message", {
    fromPubkey: inner.fromPubkey,
    screenName: inner.screenName,
    body,
    ts: inner.ts,
    msgId: inner.msgId,
    proof,
  });
  await messageDing();
}

/**
 * Ingest a chat line from a local IRC/OSCAR guest (already signed on the
 * mesh). No re-verify — the proxy holds the key. Idempotent on msgId via
 * storage collision handling upstream.
 */
export async function ingestProxyRoomChat(
  slug: string,
  inner: {
    msgId: string;
    ts: number;
    fromPubkey: string;
    screenName: string;
    body: MessageBody;
  },
): Promise<void> {
  const state = rooms.get(slug);
  if (!state) return;
  await ingestRoomChat(state, inner);
}

/** Ingest room presence for a local proxy guest into the open room UI. */
export function ingestProxyRoomPresence(
  slug: string,
  inner: { pubkey: string; screenName: string; ts: number; leaving?: boolean },
): void {
  const state = rooms.get(slug);
  if (!state) return;
  const peerId = proxyPeerIdFor(inner.pubkey);
  const knownPubkey = [...state.members.values()].some((m) => m.pubkey === inner.pubkey);
  if (inner.leaving) {
    const prev = state.members.get(peerId);
    state.members.delete(peerId);
    const stillHere = [...state.members.values()].some((m) => m.pubkey === inner.pubkey);
    if (prev && !stillHere) {
      emit(state, "system", { kind: "left", pubkey: inner.pubkey, screenName: prev.screenName });
    }
  } else {
    state.members.set(peerId, {
      pubkey: inner.pubkey,
      screenName: inner.screenName,
      ts: inner.ts,
    });
    if (!knownPubkey) {
      emit(state, "system", { kind: "joined", pubkey: inner.pubkey, screenName: inner.screenName });
    }
  }
  emit(state, "members");
}

// Wire bus listeners once — proxy emits even when the Buzz window is open.
let proxyBusWired = false;
function ensureProxyBusWired(): void {
  if (proxyBusWired) return;
  proxyBusWired = true;
  busOn(
    TOPIC_PROXY_ROOM_CHAT,
    (ev: {
      slug?: string;
      msgId?: string;
      ts?: number;
      fromPubkey?: string;
      screenName?: string;
      body?: MessageBody;
    }) => {
      if (!ev?.slug || !ev.fromPubkey || !ev.body || !ev.msgId) return;
      void ingestProxyRoomChat(ev.slug, {
        msgId: ev.msgId,
        ts: ev.ts || Date.now(),
        fromPubkey: ev.fromPubkey,
        screenName: ev.screenName || "?",
        body: ev.body,
      });
    },
  );
  busOn(
    TOPIC_PROXY_ROOM_PRESENCE,
    (ev: {
      slug?: string;
      pubkey?: string;
      screenName?: string;
      ts?: number;
      leaving?: boolean;
    }) => {
      if (!ev?.slug || !ev.pubkey) return;
      ingestProxyRoomPresence(ev.slug, {
        pubkey: ev.pubkey,
        screenName: ev.screenName || "?",
        ts: ev.ts || Date.now(),
        leaving: ev.leaving,
      });
    },
  );
}

async function handleTopic(state: RoomState, payload: unknown) {
  if (!payload || typeof payload !== "object") return;
  const { sig, ...rest } = payload as Partial<RoomTopicPayload>;
  if (!sig || !rest.setterPubkey) return;
  const inner = rest as RoomTopicInner;
  const ok = await verify(inner, sig, inner.setterPubkey);
  if (!ok) return;
  if (!isOwnerOrOp(state.meta, inner.setterPubkey)) return;
  state.meta.latestTopic = inner.text;
  await setRoomMeta(state.slug, state.meta);
  emit(state, "topic", inner);
}

async function handleKick(state: RoomState, payload: unknown) {
  if (!payload || typeof payload !== "object") return;
  const { sig, ...rest } = payload as Partial<RoomKickPayload>;
  if (!sig || !rest.signerPubkey) return;
  const inner = rest as RoomKickInner;
  const ok = await verify(inner, sig, inner.signerPubkey);
  if (!ok) return;
  if (!isOwnerOrOp(state.meta, inner.signerPubkey)) return;
  state.meta.mutedPubkeys = [...new Set([...(state.meta.mutedPubkeys || []), inner.targetPubkey])];
  await setRoomMeta(state.slug, state.meta);
  emit(state, "kick", inner);
  const id = currentIdentity()!;
  if (inner.targetPubkey === id.pubkey) {
    emit(state, "kicked-self", inner);
  }
}

async function handleBackfillReq(state: RoomState, payload: unknown, peerId: string) {
  if (!payload || typeof payload !== "object") return;
  const { sig, ...rest } = payload as Partial<RoomBackfillReqPayload>;
  if (!sig || !rest.requesterPubkey) return;
  const inner = rest as RoomBackfillReqInner;
  const ok = await verify(inner, sig, inner.requesterPubkey);
  if (!ok) return;
  const sc = scopeFor(state.slug);
  const all = await messagesFor(sc, { limit: 100 });
  const cutoff = Date.now() - 24 * 3_600_000;
  const recent = all.filter((m) => m.ts >= cutoff && m.ts > (inner.sinceTs || 0));
  const resp: RoomBackfillRespPayload = {
    messages: await Promise.all(
      recent.map(async (m) => {
        if (m.proof) {
          const verified = await verifyProof(m.proof);
          const p = verified.payload;
          if (
            verified.valid &&
            p?.type === "yore.buzz.room" &&
            p.room === state.slug &&
            p.msgId === m.msgId &&
            p.fromPubkey === m.fromPubkey &&
            (p.body as MessageBody | undefined)?.text === m.body.text
          ) {
            return {
              msgId: p.msgId as string,
              ts: p.ts as number,
              fromPubkey: p.fromPubkey as string,
              screenName: p.screenName as string,
              body: p.body as MessageBody,
              proofVersion: 1,
              proof: m.proof,
            };
          }
        }
        return {
          msgId: m.msgId,
          ts: m.ts,
          fromPubkey: m.fromPubkey,
          screenName: m.screenName || "",
          // A stored line may hold a token in `color` (a build between the Color
          // value and the hex fallback sent one); the backfill goes to peers that
          // may paint `color` with a hex-only parser, so it leaves as a send does.
          body: {
            text: m.body.text || "",
            action: m.body.action,
            style: outgoingMessageStyle(m.body.style),
          },
        };
      }),
    ),
    roomMeta: state.meta.founderPubkey
      ? {
          founderPubkey: state.meta.founderPubkey,
          ops: state.meta.ops,
          createdTs: state.meta.createdTs,
        }
      : null,
    topic: state.meta.latestTopic,
    ts: Date.now(),
  };
  try {
    await state.entry.actions.sendBackfillResp(resp, peerId);
  } catch {}
}

async function handleBackfillResp(state: RoomState, payload: unknown, _peerId: string) {
  if (!payload || typeof payload !== "object") return;
  const resp = payload as Partial<RoomBackfillRespPayload>;
  state.receivedAnyBackfill = true;
  if (resp.roomMeta && !state.meta.founderPubkey) {
    state.meta.founderPubkey = resp.roomMeta.founderPubkey;
    state.meta.ops = resp.roomMeta.ops || [resp.roomMeta.founderPubkey];
    state.meta.createdTs = resp.roomMeta.createdTs;
    await setRoomMeta(state.slug, state.meta);
    emit(state, "meta");
  }
  if (resp.topic && !state.meta.latestTopic) {
    state.meta.latestTopic = resp.topic;
    await setRoomMeta(state.slug, state.meta);
    emit(state, "topic", { text: resp.topic });
  }
  const sc = scopeFor(state.slug);
  const existing = await messagesFor(sc, { limit: 200 });
  const have = new Set(existing.map((m) => m.msgId));
  for (const m of resp.messages || []) {
    if (have.has(m.msgId)) continue;
    if (m.proof) {
      const { proof, ...fields } = m;
      if (!(await verifyRoomProof(proof, state.slug, fields))) continue;
    }
    await addMessage(sc, m.ts, {
      msgId: m.msgId,
      direction: "in",
      fromPubkey: m.fromPubkey,
      // Backfill is not signed per message: whatever a peer replays is
      // reduced to the fields Buzz draws.
      body: sanitizeMessageBody(m.body),
      screenName: m.screenName,
      proof: m.proof,
    });
  }
  emit(state, "history-loaded");
}

async function handleRoomMeta(state: RoomState, payload: unknown) {
  if (!payload || typeof payload !== "object") return;
  const { sig, ...rest } = payload as Partial<RoomMetaPayload>;
  if (!sig) return;
  // For curated rooms, only the hardcoded owner's signed metas matter; we
  // don't accept rewrites.
  if (state.meta.isCurated) return;
  // A meta is "first valid claim" until established. Once established,
  // updates must come from a current op.
  if (!state.meta.founderPubkey) {
    if (!rest.founderPubkey) return;
    const inner = rest as RoomMetaInner;
    const ok = await verify(inner, sig, inner.founderPubkey);
    if (!ok) return;
    // Tiebreak: if we claimed founder ourselves, compare ts then pubkey hash.
    if (
      state.pendingFounderClaim &&
      state.pendingFounderClaim.founderPubkey !== inner.founderPubkey
    ) {
      const ours = state.pendingFounderClaim;
      if (ours.createdTs < inner.createdTs) {
        // We're earlier, ignore.
        return;
      }
      if (ours.createdTs === inner.createdTs && ours.founderPubkey < inner.founderPubkey) {
        return;
      }
    }
    state.meta.founderPubkey = inner.founderPubkey;
    state.meta.ops = inner.ops || [inner.founderPubkey];
    state.meta.createdTs = inner.createdTs;
    await setRoomMeta(state.slug, state.meta);
    emit(state, "meta");
    return;
  }
  if (!rest.founderPubkey) return;
  const inner = rest as RoomMetaInner;
  // Subsequent update: signer must be a current op.
  const signerOk =
    (state.meta.ops || []).includes(inner.founderPubkey) ||
    inner.founderPubkey === state.meta.founderPubkey;
  if (!signerOk) return;
  const ok = await verify(inner, sig, inner.founderPubkey);
  if (!ok) return;
  state.meta.ops = inner.ops;
  await setRoomMeta(state.slug, state.meta);
  emit(state, "meta");
}

async function wireActions(state: RoomState) {
  const a = state.entry.actions;
  a.recvPresence((p, peerId) => handlePresence(state, p, peerId));
  a.recvChat((p, peerId) => handleChat(state, p, peerId));
  a.recvTopic((p) => handleTopic(state, p));
  a.recvKick((p) => handleKick(state, p));
  a.recvBackfillReq((p, peerId) => handleBackfillReq(state, p, peerId));
  a.recvBackfillResp((p, peerId) => handleBackfillResp(state, p, peerId));
  a.recvRoomMeta((p) => handleRoomMeta(state, p));
  state.entry.room.onPeerJoin((peerId) => {
    console.log("[Buzz] room", state.slug, "peer joined:", peerId);
    // Targeted hello + retries + heartbeat all handled by the presence
    // protocol installed in joinRoom — no manual rebroadcast needed.
  });
  state.entry.room.onPeerLeave((peerId) => {
    console.log("[Buzz] room", state.slug, "peer left:", peerId);
    const member = state.members.get(peerId);
    if (!member) return;
    state.members.delete(peerId);
    const stillHere = [...state.members.values()].some((m) => m.pubkey === member.pubkey);
    if (!stillHere) {
      emit(state, "system", { kind: "left", pubkey: member.pubkey, screenName: member.screenName });
    }
    emit(state, "members");
  });
}

/** How a room line is sent: a `/me` action, and the composer's text style
 *  (the same `MessageStyle` an IM carries). */
type ChatSendOptions = { action?: boolean; style?: MessageStyle };

export async function sendChatMessage(slug: string, text: string, opts: ChatSendOptions = {}) {
  const state = rooms.get(slug);
  if (!state) return;
  const id = currentIdentity()!;
  const body: MessageBody = { text };
  if (opts.action) body.action = true;
  const style = outgoingMessageStyle(opts.style);
  if (style) body.style = style;
  const msgId = newMsgId();
  const ts = Date.now();
  const inner: RoomChatInner = {
    msgId,
    ts,
    fromPubkey: id.pubkey,
    screenName: id.screenName!,
    body,
    proofVersion: 1,
  };
  const sig = await signAsMe(inner);
  const proof = await createRoomProof(state.slug, inner);
  const signed: RoomChatPayload = { ...inner, sig, proof };
  let payload: RoomChatPayload | InvitePayload = signed;
  if (state.password) {
    // Encrypt the SIGNED line: handleChat decrypts and then verifies, so a
    // bare `inner` (no sig) was dropped by every receiver.
    const key = await passwordKey(state.password, state.slug);
    payload = await encryptWithKey(signed, key);
  }
  const sc = scopeFor(slug);
  await addMessage(sc, ts, {
    msgId,
    direction: "out",
    fromPubkey: id.pubkey,
    body,
    screenName: id.screenName!,
    proof,
  });
  emit(state, "message", {
    fromPubkey: id.pubkey,
    screenName: id.screenName!,
    body,
    ts,
    msgId,
    fromSelf: true,
    proof,
  });
  // The local Buzz app and IRC/OSCAR proxies share a Trystero room, whose
  // broadcasts have no self-echo. Complete that local delivery leg directly
  // for plaintext rooms only: legacy proxies deliberately do not participate
  // in password-room encryption and must not see those messages locally.
  if (!state.password) {
    deliverLocalRoomChatToGuests(slug, id.pubkey, id.screenName!, text, !!opts.action);
  }
  try {
    await state.entry.actions.sendChat(payload);
  } catch (e) {
    console.warn(e);
  }
}

// Local-only line in a room's log (mIRC's /echo): persisted + emitted so
// the open window renders it, but never sent to peers. Used by the Buzz
// scripting layer (Chat.echo) so a script can talk to its own user
// without spamming the channel.
export async function localEcho(slug: string, text: string) {
  const state = rooms.get(slug);
  if (!state) return;
  const id = currentIdentity()!;
  const body = { text, style: { italic: true } };
  const msgId = newMsgId();
  const ts = Date.now();
  const sc = scopeFor(slug);
  await addMessage(sc, ts, {
    msgId,
    direction: "out",
    fromPubkey: id.pubkey,
    body,
    screenName: id.screenName!,
    local: true,
  });
  emit(state, "message", {
    fromPubkey: id.pubkey,
    screenName: id.screenName!,
    body,
    ts,
    msgId,
    fromSelf: true,
    local: true,
  });
}

export async function setTopic(slug: string, text: string) {
  const state = rooms.get(slug);
  if (!state) return false;
  const id = currentIdentity()!;
  if (!isOwnerOrOp(state.meta, id.pubkey)) return false;
  const inner = { text, ts: Date.now(), setterPubkey: id.pubkey };
  const sig = await signAsMe(inner);
  state.meta.latestTopic = text;
  await setRoomMeta(state.slug, state.meta);
  emit(state, "topic", inner);
  try {
    await state.entry.actions.sendTopic({ ...inner, sig });
  } catch {}
  return true;
}

export async function kickFromRoom(slug: string, targetPubkey: string, reason = "") {
  const state = rooms.get(slug);
  if (!state) return false;
  const id = currentIdentity()!;
  if (!isOwnerOrOp(state.meta, id.pubkey)) return false;
  const inner = { targetPubkey, reason, ts: Date.now(), signerPubkey: id.pubkey };
  const sig = await signAsMe(inner);
  state.meta.mutedPubkeys = [...new Set([...(state.meta.mutedPubkeys || []), targetPubkey])];
  await setRoomMeta(state.slug, state.meta);
  emit(state, "kick", inner);
  try {
    await state.entry.actions.sendKick({ ...inner, sig });
  } catch {}
  return true;
}

export function isOwnerOrOpOf(slug: string, pubkey: string) {
  const state = rooms.get(slug);
  if (!state) return false;
  return isOwnerOrOp(state.meta, pubkey);
}

export function listRooms() {
  return [...rooms.keys()];
}

// Listen for proxy guest room traffic as soon as the Buzz app module loads,
// so chat arrives even before a particular room window is opened (messages
// for rooms that aren't open yet are dropped — open the room first).
ensureProxyBusWired();
