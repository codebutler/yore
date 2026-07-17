import { ensureOnline, getTrystero, SELF } from "../network/index.js";
import { installPresenceProtocol } from "../network/presence.js";
import { emit as busEmit } from "../bus.js";
import { current as currentIdentity, loadOrCreate as loadIdentity } from "./identity.ts";
import { verifyEnvelope } from "./protocol.ts";
import {
  ensureAllFolders,
  writeMessage,
  moveMessage,
  findInboxMsgIds,
  findOutboxEnvelopes,
  updateEnvelope,
} from "./store.ts";

const APP_ID = "cb-mail";
const ROOM_ID = "cb-mail-lobby";
const ACK_TIMEOUT_MS = 10_000;

export const TOPIC_RECEIVED = "cb.mail.received";
export const TOPIC_SENT = "cb.mail.sent";
export const TOPIC_ROSTER = "cb.mail.roster.changed";
export const TOPIC_OUTBOX = "cb.mail.outbox.changed";

let room: {
  makeAction: (arg0: string) => [any, any];
  onPeerLeave: (arg0: (peerId: any) => void) => void;
  onPeerJoin: (arg0: (peerId: any) => void) => void;
  leave: () => void;
} | null = null;
let actions: { sendAck: any; sendMail: any } | null = null;
let presence: { stop: any; announce?: (target: any) => Promise<void> } | null = null;
let inboxMsgIds: Set<unknown> | null = null;
const roster = new Map(); // peerId → { pubkey, screenName, lastSeen }
const pubkeyIndex = new Map(); // pubkey → peerId
const knownPeers = new Map(); // pubkey → { screenName, lastSeen }
const pendingAcks = new Map(); // msgId → { timer, outboxId }

function notifyRoster() {
  busEmit(TOPIC_ROSTER);
}
function notifyOutbox() {
  busEmit(TOPIC_OUTBOX);
}

export function getKnownPeers() {
  return [...knownPeers.entries()].map(([pubkey, rec]) => ({ pubkey, ...rec }));
}

export async function start() {
  if (room) return;
  await loadIdentity();
  await ensureAllFolders();
  inboxMsgIds = await findInboxMsgIds();
  await ensureOnline();
  const trystero = getTrystero();
  const joinedRoom = trystero.joinRoom({ appId: APP_ID }, ROOM_ID);
  room = joinedRoom;

  const [sendMail, recvMail] = joinedRoom.makeAction("mail");
  const [sendAck, recvAck] = joinedRoom.makeAction("ack");
  actions = { sendMail, sendAck };

  recvMail((payload: any, peerId: any) =>
    handleMail(payload, peerId).catch((e) => console.error("[mail] recv mail:", e)),
  );
  recvAck((payload: any, peerId: any) =>
    handleAck(payload, peerId).catch((e) => console.error("[mail] recv ack:", e)),
  );

  presence = installPresenceProtocol(joinedRoom, {
    action: "presence",
    build: () => {
      const me = currentIdentity();
      return {
        pubkey: me.signingPubkey,
        screenName: me.screenName,
        ts: Date.now(),
      };
    },
    recv: handlePresence,
  });

  joinedRoom.onPeerLeave(handlePeerLeave);
  joinedRoom.onPeerJoin((peerId: any) => {
    setTimeout(
      () => retryOutboxFor(peerId).catch((e) => console.error("[mail] retry outbox:", e)),
      250,
    );
  });
}

export function stop() {
  if (presence) {
    try {
      presence.stop();
    } catch {}
    presence = null;
  }
  if (room) {
    try {
      room.leave();
    } catch {}
    room = null;
  }
  actions = null;
  roster.clear();
  pubkeyIndex.clear();
  for (const entry of pendingAcks.values()) clearTimeout(entry.timer);
  pendingAcks.clear();
  notifyRoster();
}

function handlePresence(payload: { pubkey: any; screenName: any }, peerId: any) {
  if (!payload || typeof payload !== "object") return;
  const { pubkey, screenName } = payload;
  if (typeof pubkey !== "string" || pubkey.length === 0) return;
  const now = Date.now();
  roster.set(peerId, { peerId, pubkey, screenName: String(screenName || ""), lastSeen: now });
  pubkeyIndex.set(pubkey, peerId);
  knownPeers.set(pubkey, { screenName: String(screenName || ""), lastSeen: now });
  notifyRoster();
  retryOutboxFor(peerId).catch((e) => console.error("[mail] retry on presence:", e));
}

function handlePeerLeave(peerId: any) {
  const rec = roster.get(peerId);
  if (!rec) return;
  pubkeyIndex.delete(rec.pubkey);
  roster.delete(peerId);
  notifyRoster();
}

async function handleMail(
  envelope: { from: any; to: any; msgId: any; sig: any; fromName: any },
  peerId: any,
) {
  if (!envelope || typeof envelope !== "object") return;
  if (typeof envelope.from !== "string" || typeof envelope.to !== "string") return;
  if (typeof envelope.msgId !== "string") return;
  if (typeof envelope.sig !== "string") return;
  const me = currentIdentity();
  if (envelope.to !== me.signingPubkey) return;
  const ok = await verifyEnvelope(envelope);
  if (!ok) {
    console.warn("[mail] signature failed from peer", peerId);
    return;
  }
  if (!inboxMsgIds) inboxMsgIds = await findInboxMsgIds();
  if (inboxMsgIds.has(envelope.msgId)) {
    sendAckFor(envelope.msgId, peerId);
    return;
  }
  const stored = {
    ...envelope,
    receivedAt: Date.now(),
    readAt: undefined,
  };
  const { id } = await writeMessage("Inbox", stored);
  inboxMsgIds.add(envelope.msgId);
  if (envelope.fromName) {
    knownPeers.set(envelope.from, { screenName: envelope.fromName, lastSeen: Date.now() });
  }
  sendAckFor(envelope.msgId, peerId);
  busEmit(TOPIC_RECEIVED, { id, envelope: stored });
}

function sendAckFor(msgId: any, peerId: any) {
  if (!actions) return;
  try {
    actions.sendAck({ msgId, ts: Date.now() }, peerId);
  } catch (e) {
    console.warn("[mail] sendAck threw:", e);
  }
}

async function handleAck(payload: { msgId: any }, _peerId: any) {
  if (!payload || typeof payload.msgId !== "string") return;
  const pending = pendingAcks.get(payload.msgId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingAcks.delete(payload.msgId);
  try {
    await moveMessage(pending.outboxId, "Sent");
  } catch (e) {
    console.error("[mail] move to Sent failed:", e);
    return;
  }
  busEmit(TOPIC_SENT, { msgId: payload.msgId });
  notifyOutbox();
}

// Resolve an envelope's recipient to a send target. Mail to your own
// address has no peer presence to wait on, so it routes to the network
// layer's SELF target, which loops it back through handleMail (Inbox) and
// the ack through handleAck (Outbox -> Sent) — the same path a peer takes.
function resolveTarget(toPubkey: any) {
  if (toPubkey === currentIdentity().signingPubkey) return SELF;
  return pubkeyIndex.get(toPubkey) || null;
}

async function attemptDelivery(outboxId: any, envelope: { msgId: any; to: any; attempts: any }) {
  if (!actions) return;
  if (pendingAcks.has(envelope.msgId)) return;
  const target = resolveTarget(envelope.to);
  if (!target) return;
  await updateEnvelope(outboxId, {
    attempts: (envelope.attempts || 0) + 1,
    lastAttemptAt: Date.now(),
  });
  try {
    actions.sendMail(envelope, target);
  } catch (e) {
    console.warn("[mail] sendMail threw:", e);
    return;
  }
  const timer = setTimeout(() => {
    pendingAcks.delete(envelope.msgId);
  }, ACK_TIMEOUT_MS);
  pendingAcks.set(envelope.msgId, { timer, outboxId });
}

async function retryOutboxFor(peerId: any) {
  if (!actions) return;
  const rec = roster.get(peerId);
  if (!rec) return;
  const items = await findOutboxEnvelopes();
  for (const item of items) {
    if (item.envelope.to !== rec.pubkey) continue;
    if (pendingAcks.has(item.envelope.msgId)) continue;
    attemptDelivery(item.id, item.envelope).catch((e) => console.error("[mail] retry:", e));
  }
}

export async function retryAllPending() {
  if (!actions) return;
  const items = await findOutboxEnvelopes();
  for (const item of items) {
    if (pendingAcks.has(item.envelope.msgId)) continue;
    if (!resolveTarget(item.envelope.to)) continue;
    attemptDelivery(item.id, item.envelope).catch((e) => console.error("[mail] retry all:", e));
  }
}

export function registerKnownPeer(pubkey: string | any[], screenName: string) {
  if (typeof pubkey !== "string" || pubkey.length === 0) return;
  const prev = knownPeers.get(pubkey);
  knownPeers.set(pubkey, {
    screenName: screenName || prev?.screenName || "",
    lastSeen: prev?.lastSeen || 0,
  });
  notifyRoster();
}
