// chat-bridge.ts — minimal Buzz room join/send/recv for the guest proxy.
// Does not touch apps/buzz (no storage / UI). Wire format matches rooms.ts.
// Each proxy TCP session speaks as its own ephemeral GuestIdentity.

import { YoreError } from "../../../std/errors.ts";
import {
  joinChatRoom,
  leaveChatRoom,
  getJoinedRoom,
  listJoinedRooms,
  sign,
  newMsgId,
} from "../../chat/internal/lobby.ts";
import {
  setRoomList,
  TOPIC_PRESENCE_CHANGED,
  TOPIC_PEER_JOINED,
  getRoster,
  isProxyPeerId,
  findPeerByPubkey,
  getByPubkey,
} from "../../presence.ts";
import { adoptLocalPresence } from "../../presence/internal/roster.ts";
import { on as busOn, emit as busEmit } from "../../bus.ts";
import {
  ensureBuzzService,
  releaseBuzzService,
  getLobbyActions,
  resolvePeer,
  selfPeerId,
} from "../../chat-proxy.ts";
import { current as hostIdentity } from "../../identity/internal/keys.ts";
import type { PeerTarget } from "../../chat/internal/lobby.ts";
import type { PresencePayload } from "../../chat/internal/protocol.ts";
import type { GuestIdentity } from "./guest-identity.ts";
import { dbg, warn } from "../../chat/internal/debug.ts";
import type { SignedProof } from "../../proof.ts";
import { createImProof, createRoomProof } from "../../chat-proof.ts";
import {
  checkImEnvelope,
  checkRoomLine,
  senderCandidatesForPeer,
  traceChatSignatureReject,
  proofSigner,
} from "../../chat/internal/protocol.ts";
import { promiseFrom } from "../../../std/promise.ts";

/** Bus topics consumed by apps/buzz/rooms.ts for local UI ingest. */
export const TOPIC_PROXY_ROOM_CHAT = "yore.buzz.proxy.room-chat";
export const TOPIC_PROXY_ROOM_PRESENCE = "yore.buzz.proxy.room-presence";

export type ChatStyle = { action?: boolean };

/** Shared guest wire builder; the proof is signed by the ephemeral guest key. */
export async function signedGuestIm(
  identity: GuestIdentity,
  toPubkey: string,
  body: { text: string; action?: boolean },
) {
  const inner = {
    msgId: newMsgId(),
    body,
    ts: Date.now(),
    toPubkey,
    proofVersion: 1 as const,
    sigv: 2 as const,
  };
  const sig = await sign(inner, identity.signingPrivateKey);
  const proof = await createImProof(
    inner,
    identity.signingPubkey,
    proofSigner(identity.signingPrivateKey),
  );
  return { ...inner, sig, proof };
}

export async function signedGuestRoomLine(
  identity: GuestIdentity,
  room: string,
  body: { text: string; action?: boolean },
) {
  const inner = {
    msgId: newMsgId(),
    ts: Date.now(),
    fromPubkey: identity.signingPubkey,
    screenName: identity.screenName || "guest",
    body,
    proofVersion: 1 as const,
    room,
    sigv: 2 as const,
  };
  const sig = await sign(inner, identity.signingPrivateKey);
  const proof = await createRoomProof(room, inner, proofSigner(identity.signingPrivateKey));
  return { ...inner, sig, proof };
}

export interface BridgeHandlers {
  /** Guest identity for this TCP session — set before acquireBridge. */
  identity: GuestIdentity;
  onIm?: (fromPubkey: string, screenName: string, text: string, action?: boolean) => void;
  onChat?: (
    slug: string,
    fromPubkey: string,
    screenName: string,
    text: string,
    action?: boolean,
  ) => void;
  onRoster?: () => void;
  onPeerOffline?: (pubkey: string) => void;
}

function hasGuestIdentity(handlers: BridgeHandlers): boolean {
  return Boolean(handlers.identity);
}

const roomHandlers = new Map<string, Set<BridgeHandlers>>();
let lobbyWired = false;
const proxySessions = new Set<BridgeHandlers>();
let guestHeartbeat: ReturnType<typeof setInterval> | null = null;
const GUEST_HEARTBEAT_MS = 15_000;

function refreshHostRoomList(): void {
  // Host presence still reflects rooms the headless service has joined
  // (shared Trystero handles). Guest room lists live on each GuestIdentity.
  setRoomList(listJoinedRooms());
}

function guestPresencePayload(id: GuestIdentity, status = id.status): PresencePayload {
  const host = hostIdentity();
  return {
    pubkey: id.signingPubkey,
    ecdhPubkey: id.ecdhPubkey,
    screenName: id.screenName,
    status,
    awayMsg: status === "away" ? id.awayMsg : "",
    profile: "",
    rooms: [...id.rooms],
    nowPlaying: "",
    playingGame: "",
    ts: Date.now(),
    ...(host ? { host: host.signingPubkey } : {}),
    peerId: selfPeerId(),
    presenceVersion: 2,
  };
}

async function announceGuest(
  id: GuestIdentity,
  status = id.status,
  targetPeerId?: string,
): Promise<void> {
  const actions = getLobbyActions();
  if (!actions) return;
  const payload = guestPresencePayload(id, status);
  adoptLocalPresence(payload);
  const sig = await sign(payload, id.signingPrivateKey);
  try {
    await actions.sendPresence({ ...payload, sig }, targetPeerId);
  } catch (e) {
    warn("bridge: guest presence failed", String(e));
  }
}

async function goodbyeGuest(id: GuestIdentity): Promise<void> {
  const actions = getLobbyActions();
  // Offline payload drops the local roster row (and plays the door slam).
  const payload = guestPresencePayload(id, "offline");
  adoptLocalPresence(payload);
  if (!actions) return;
  const sig = await sign(payload, id.signingPrivateKey);
  try {
    await actions.sendPresence({ ...payload, sig });
  } catch {
    /* */
  }
}

function ensureGuestHeartbeat(): void {
  if (guestHeartbeat) return;
  guestHeartbeat = setInterval(() => {
    for (const h of proxySessions) {
      void announceGuest(h.identity);
    }
  }, GUEST_HEARTBEAT_MS);
}

function stopGuestHeartbeatIfIdle(): void {
  if (proxySessions.size > 0) return;
  if (guestHeartbeat) {
    clearInterval(guestHeartbeat);
    guestHeartbeat = null;
  }
}

/** The bridge applies the same peer-to-identity rule as the Buzz window. */
export async function checkBridgeImSender(
  payload: unknown,
  peerId: string,
  ownPeerId: string,
  roster: readonly { pubkey: string; screenName: string | null; peerId?: string }[],
  me: { pubkey: string; screenName: string | null } | null,
): Promise<{ pubkey: string; screenName: string } | null> {
  const candidates = senderCandidatesForPeer(peerId, ownPeerId, roster, me, isProxyPeerId);
  if (!candidates.length) {
    traceChatSignatureReject("unbound-peer", "", "im");
    return null;
  }
  const checked = await checkImEnvelope(
    payload,
    candidates.map((candidate) => candidate.pubkey),
  );
  if (!checked.ok) return null;
  const rec = candidates.find((candidate) => candidate.pubkey === checked.pubkey);
  return { pubkey: checked.pubkey, screenName: rec?.screenName || "unknown" };
}

function wireLobbyOnce(): Promise<void> {
  return promiseFrom(() => {
    if (lobbyWired) return;
    lobbyWired = true;
    const actions = getLobbyActions();
    if (!actions) return;

    actions.recvIm(async (payload, peerId) => {
      if (!payload || typeof payload !== "object") return;
      const rest = payload as {
        msgId?: string;
        body?: { text?: string; action?: boolean };
        ts?: number;
        toPubkey?: string;
        proofVersion?: number;
      };
      if (!rest.body) return;
      const host = hostIdentity();
      const rec = await checkBridgeImSender(
        payload,
        peerId,
        selfPeerId(),
        getRoster(),
        host ? { pubkey: host.signingPubkey, screenName: host.screenName } : null,
      );
      if (!rec) return;
      const { pubkey, screenName } = rec;
      const text = rest.body.text || "";
      const action = !!rest.body.action;
      const to = rest.toPubkey;
      for (const h of proxySessions) {
        if (to && to !== h.identity.signingPubkey) continue;
        h.onIm?.(pubkey, screenName, text, action);
      }
    });

    busOn(TOPIC_PRESENCE_CHANGED, () => {
      for (const h of proxySessions) h.onRoster?.();
    });

    busOn(TOPIC_PEER_JOINED, (ev: unknown) => {
      const peerId = (ev as { peerId?: string } | null)?.peerId;
      if (!peerId || isProxyPeerId(peerId)) return;
      for (const h of proxySessions) {
        void announceGuest(h.identity, h.identity.status, peerId);
      }
    });
  });
}

export async function acquireBridge(handlers: BridgeHandlers): Promise<() => void> {
  if (!hasGuestIdentity(handlers)) throw new Error("acquireBridge: missing guest identity");
  await ensureBuzzService("proxy");
  await wireLobbyOnce();
  proxySessions.add(handlers);
  ensureGuestHeartbeat();
  try {
    await announceGuest(handlers.identity);
  } catch (e) {
    proxySessions.delete(handlers);
    stopGuestHeartbeatIfIdle();
    void releaseBuzzService("proxy");
    throw e;
  }
  return () => {
    // Capture before callers null out session state / identity getters.
    const id = handlers.identity;
    proxySessions.delete(handlers);
    for (const set of roomHandlers.values()) set.delete(handlers);
    void goodbyeGuest(id);
    stopGuestHeartbeatIfIdle();
    void releaseBuzzService("proxy");
  };
}

/** Deliver an IM from the host Buzz app to a local proxy guest (no mesh). */
export function deliverLocalImToGuest(
  toPubkey: string,
  fromPubkey: string,
  screenName: string,
  text: string,
  action = false,
): boolean {
  let hit = false;
  for (const h of proxySessions) {
    if (h.identity.signingPubkey !== toPubkey) continue;
    h.onIm?.(fromPubkey, screenName, text, action);
    hit = true;
  }
  return hit;
}

export function isLocalProxyGuest(pubkey: string): boolean {
  return isProxyPeerId(findPeerByPubkey(pubkey) || "");
}

/**
 * Deliver a room line authored by the local Buzz user to IRC/OSCAR guests.
 *
 * The windowed Buzz app and guest proxies share one ref-counted Trystero room
 * handle. Trystero deliberately does not echo a peer's own broadcast back to
 * that peer, so locally hosted guests need this in-process leg just like IMs
 * do above.
 */
export function deliverLocalRoomChatToGuests(
  slug: string,
  fromPubkey: string,
  screenName: string,
  text: string,
  action = false,
): void {
  const s = slug.replace(/^#/, "").toLowerCase();
  for (const h of roomHandlers.get(s) || []) {
    h.onChat?.(s, fromPubkey, screenName, text, action);
  }
}

const PEER_OFFLINE = "Peer offline";

/** Sends a guest's message; answers "" or what kept it from being sent. */
export async function sendImToPubkey(
  identity: GuestIdentity,
  pubkey: string,
  text: string,
  style: ChatStyle = {},
): Promise<string> {
  const actions = getLobbyActions();
  if (!actions) return PEER_OFFLINE;

  // Local host identity — deliver to our own peer id (the loopback) so the Buzz app recv path runs.
  const host = hostIdentity();
  if (host && pubkey === host.signingPubkey) {
    const body: { text: string; action?: boolean } = { text };
    if (style.action) body.action = true;
    const payload = await signedGuestIm(identity, pubkey, body);
    try {
      await actions.sendIm(payload, selfPeerId());
      return "";
    } catch (e) {
      warn("bridge: sendIm to host failed", String(e));
      return PEER_OFFLINE;
    }
  }

  // Another local proxy guest — deliver in-process.
  if (isLocalProxyGuest(pubkey)) {
    deliverLocalImToGuest(
      pubkey,
      identity.signingPubkey,
      identity.screenName,
      text,
      !!style.action,
    );
    return "";
  }

  let peerId: PeerTarget | null = resolvePeer(pubkey);
  if (!peerId) {
    if (pubkey === identity.signingPubkey) peerId = selfPeerId();
    else return PEER_OFFLINE;
  }
  if (isProxyPeerId(peerId)) {
    deliverLocalImToGuest(
      pubkey,
      identity.signingPubkey,
      identity.screenName,
      text,
      !!style.action,
    );
    return "";
  }
  const body: { text: string; action?: boolean } = { text };
  if (style.action) body.action = true;
  const payload = await signedGuestIm(identity, pubkey, body);
  try {
    await actions.sendIm(payload, peerId);
    return "";
  } catch (e) {
    warn("bridge: sendIm failed", String(e));
    return e instanceof YoreError && e.code === "unproven" ? e.message : PEER_OFFLINE;
  }
}

export async function setGuestStatus(
  identity: GuestIdentity,
  status: string,
  awayMsg = "",
): Promise<void> {
  identity.status = status;
  identity.awayMsg = awayMsg;
  await announceGuest(identity, status);
}

/** Keep a guest's Buzz presence and IRC nickname attached to the same key. */
export async function renameBridgeGuest(
  identity: GuestIdentity,
  screenName: string,
): Promise<void> {
  identity.screenName = screenName;
  await announceGuest(identity);
  // Lobby presence updates the IRC side, but room membership is maintained
  // separately. Reannounce in every joined room so Buzz (and remote peers)
  // replace this guest's old name under the same signing key.
  for (const slug of identity.rooms) {
    const pres = {
      pubkey: identity.signingPubkey,
      screenName,
      ts: Date.now(),
      room: slug,
      peerId: selfPeerId(),
      presenceVersion: 3 as const,
    };
    const entry = getJoinedRoom(slug);
    if (entry) {
      try {
        const sig = await sign(pres, identity.signingPrivateKey);
        await entry.actions.sendPresence({ ...pres, sig });
      } catch (e) {
        warn("bridge: room rename presence failed", slug, String(e));
      }
    }
    busEmit(TOPIC_PROXY_ROOM_PRESENCE, { slug, ...pres });
  }
}

export async function joinBridgeRoom(slug: string, handlers: BridgeHandlers): Promise<boolean> {
  const s = slug.replace(/^#/, "").toLowerCase();
  const identity = handlers.identity;
  try {
    const entry = await joinChatRoom(s);
    let set = roomHandlers.get(s);
    if (!set) {
      set = new Set();
      roomHandlers.set(s, set);
      entry.actions.recvChat(async (payload) => {
        if (!payload || typeof payload !== "object") return;
        const p = payload as {
          sig?: string;
          msgId?: string;
          fromPubkey?: string;
          screenName?: string;
          body?: { text?: string; action?: boolean };
          ciphertext?: string;
          proof?: SignedProof;
          proofVersion?: number;
        };
        // Skip password-room envelopes for the proxy MVP.
        if (p.ciphertext && !p.fromPubkey) return;
        const checked = await checkRoomLine(payload, s);
        if (!checked.ok || !p.body || !p.fromPubkey) return;
        const text = p.body.text || "";
        const action = !!p.body.action;
        for (const h of roomHandlers.get(s) || []) {
          h.onChat?.(s, p.fromPubkey, p.screenName || "?", text, action);
        }
      });
    }
    set.add(handlers);
    if (!identity.rooms.includes(s)) identity.rooms.push(s);
    // Announce this guest in-room + refresh mesh presence rooms list.
    const pres = {
      pubkey: identity.signingPubkey,
      screenName: identity.screenName,
      ts: Date.now(),
      room: s,
      peerId: selfPeerId(),
      presenceVersion: 3 as const,
    };
    const psig = await sign(pres, identity.signingPrivateKey);
    try {
      await entry.actions.sendPresence({ ...pres, sig: psig });
    } catch {}
    // Local Buzz UI (same Trystero peer — no self-echo) sees the join via bus.
    busEmit(TOPIC_PROXY_ROOM_PRESENCE, { slug: s, ...pres });
    await announceGuest(identity);
    refreshHostRoomList();
    return true;
  } catch (e) {
    warn("bridge: joinRoom failed", s, String(e));
    return false;
  }
}

/**
 * Leave a Buzz room for one proxy session.
 * @param opts.silent — skip lobby presence refresh (used on full TCP disconnect,
 *   where goodbyeGuest owns the offline announce; otherwise leaveBridgeRoom's
 *   announceGuest races and puts the guest back Online).
 */
export async function leaveBridgeRoom(
  slug: string,
  handlers: BridgeHandlers,
  opts: { silent?: boolean } = {},
): Promise<void> {
  const s = slug.replace(/^#/, "").toLowerCase();
  const id = handlers.identity;
  id.rooms = id.rooms.filter((r) => r !== s);
  busEmit(TOPIC_PROXY_ROOM_PRESENCE, {
    slug: s,
    pubkey: id.signingPubkey,
    screenName: id.screenName,
    ts: Date.now(),
    leaving: true,
  });
  // In-room goodbye while we still hold a join ref.
  const entry = getJoinedRoom(s);
  if (entry) {
    try {
      const pres = {
        pubkey: id.signingPubkey,
        screenName: id.screenName,
        ts: Date.now(),
        leaving: true as const,
        room: s,
        peerId: selfPeerId(),
        presenceVersion: 3 as const,
      };
      const psig = await sign(pres, id.signingPrivateKey);
      await entry.actions.sendPresence({ ...pres, sig: psig });
    } catch {
      /* */
    }
  }
  const set = roomHandlers.get(s);
  if (set) {
    set.delete(handlers);
    if (set.size === 0) {
      roomHandlers.delete(s);
      // Refcounted — safe if the Buzz app still holds the room.
      leaveChatRoom(s);
      refreshHostRoomList();
    }
  }
  // Only refresh lobby presence if this session is still live. On TCP close
  // release()/goodbyeGuest runs instead — announcing here would revive the row.
  if (!opts.silent && proxySessions.has(handlers)) {
    await announceGuest(id);
  }
}

export async function sendBridgeChat(
  identity: GuestIdentity,
  slug: string,
  text: string,
  style: ChatStyle = {},
): Promise<boolean> {
  const s = slug.replace(/^#/, "").toLowerCase();
  const entry = getJoinedRoom(s);
  if (!entry) return false;
  const body: { text: string; action?: boolean } = { text };
  if (style.action) body.action = true;
  const inner = await signedGuestRoomLine(identity, s, body);
  try {
    await entry.actions.sendChat(inner);
    // Local Buzz room UI — wire has no self-echo for our shared peer.
    busEmit(TOPIC_PROXY_ROOM_CHAT, { slug: s, ...inner });
    // Other guests on this desktop share the same peer too, so they never
    // hear this line from the wire either (mIRC and XChat in one room).
    for (const h of roomHandlers.get(s) || []) {
      if (h.identity.signingPubkey === identity.signingPubkey) continue;
      h.onChat?.(s, inner.fromPubkey, inner.screenName, text, !!style.action);
    }
    return true;
  } catch (e) {
    warn("bridge: sendChat failed", String(e));
    return false;
  }
}

export function listBridgeRooms(): string[] {
  return listJoinedRooms();
}

/** Guests currently in a room — used when the Buzz UI opens a room late. */
export function listGuestIdentitiesInRoom(
  slug: string,
): { pubkey: string; screenName: string; ts: number }[] {
  const s = slug.replace(/^#/, "").toLowerCase();
  const out: { pubkey: string; screenName: string; ts: number }[] = [];
  for (const h of proxySessions) {
    if (!h.identity.rooms.includes(s)) continue;
    out.push({
      pubkey: h.identity.signingPubkey,
      screenName: h.identity.screenName,
      ts: Date.now(),
    });
  }
  return out;
}

export { dbg, getByPubkey };
