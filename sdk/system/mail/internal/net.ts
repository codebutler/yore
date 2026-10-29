import { ensureOnline } from "../../yorenet.ts";
import { getTrystero, SELF } from "../../yorenet/internal/fabric.ts";
import { installPresenceProtocol } from "../../presence/internal/protocol.ts";
import { emit as busEmit } from "../../bus.ts";
import {
  requireCurrent as currentIdentity,
  loadOrCreate as loadIdentity,
} from "../../identity/internal/keys.ts";
import { verifyEnvelope, isSignedMailEnvelope, type SignedMailEnvelope } from "./protocol.ts";
import { acceptHello, signHello } from "./presence.ts";
import {
  ensureAllFolders,
  writeMessage,
  moveMessage,
  findInboxMsgIds,
  findOutboxEnvelopes,
  updateEnvelope,
} from "./store.ts";

const APP_ID = "yore-mail";
const ROOM_ID = "yore-mail-lobby";
const ACK_TIMEOUT_MS = 10_000;

export const TOPIC_RECEIVED = "yore.mail.received";
export const TOPIC_SENT = "yore.mail.sent";
export const TOPIC_ROSTER = "yore.mail.roster.changed";
export const TOPIC_OUTBOX = "yore.mail.outbox.changed";

// Loose structural shape of the Trystero room + its action pairs — this
// module only ever calls these members, so a narrow local interface (rather
// than importing Trystero's full types) is the right level of typing here.
// `SELF` is the network module's loopback sentinel — accepted anywhere a
// real peerId is, so every send target is either a peerId or SELF.
type MailTarget = string | typeof SELF;
type MailAction<T = unknown> = [
  (data: T, target?: MailTarget) => void,
  (fn: (data: T, peerId: string) => void) => void,
];
interface MailRoom {
  makeAction: <T = unknown>(name: string) => MailAction<T>;
  onPeerLeave: (fn: (peerId: string) => void) => void;
  onPeerJoin: (fn: (peerId: string) => void) => void;
  leave: () => void;
}
interface MailAck {
  msgId: string;
  ts: number;
}
interface MailActions {
  sendMail: (envelope: SignedMailEnvelope, target?: MailTarget) => void;
  sendAck: (payload: MailAck, target?: MailTarget) => void;
}
interface RosterRec {
  peerId: string;
  pubkey: string;
  screenName: string;
  lastSeen: number;
}
interface KnownPeerRec {
  screenName: string;
  lastSeen: number;
}
interface PendingAck {
  timer: ReturnType<typeof setTimeout>;
  outboxId: string;
  target: MailTarget;
}

let room: MailRoom | null = null;
let actions: MailActions | null = null;
let presence: { stop: () => void } | null = null;
let inboxMsgIds: Set<string> | null = null;
const roster = new Map<string, RosterRec>(); // peerId → { pubkey, screenName, lastSeen }
const pubkeyIndex = new Map<string, string>(); // pubkey → peerId
const knownPeers = new Map<string, KnownPeerRec>(); // pubkey → { screenName, lastSeen }
const pendingAcks = new Map<string, PendingAck>(); // msgId → { timer, outboxId }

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
  const joinedRoom = trystero.joinRoom({ appId: APP_ID }, ROOM_ID) as unknown as MailRoom;
  room = joinedRoom;
  const seenHellos = new Map<string, number>(); // scoped to this room join
  const warnedClockSkew = new Set<string>();

  const [sendMail, recvMail] = joinedRoom.makeAction<SignedMailEnvelope>("mail");
  const [sendAck, recvAck] = joinedRoom.makeAction<MailAck>("ack");
  actions = { sendMail, sendAck };

  recvMail((payload: unknown, peerId: string) =>
    handleMail(payload, peerId).catch((e) => console.error("[mail] recv mail:", e)),
  );
  recvAck((payload: unknown, peerId: string) =>
    handleAck(payload, peerId).catch((e) => console.error("[mail] recv ack:", e)),
  );

  presence = installPresenceProtocol(joinedRoom, {
    action: "presence",
    build: () => signHello(currentIdentity(), String(trystero.selfId), ROOM_ID),
    recv: (payload, peerId) => {
      void handlePresence(payload, peerId, joinedRoom, seenHellos, warnedClockSkew).catch((e) =>
        console.error("[mail] recv presence:", e),
      );
    },
  });

  joinedRoom.onPeerLeave(handlePeerLeave);
  joinedRoom.onPeerJoin((peerId) => {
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

async function handlePresence(
  payload: unknown,
  peerId: string,
  joinedRoom: MailRoom,
  seenHellos: Map<string, number>,
  warnedClockSkew: Set<string>,
) {
  const p = await acceptHello(payload, peerId, ROOM_ID, seenHellos, Date.now(), warnedClockSkew);
  if (!p || room !== joinedRoom) return;
  const pubkey = p.pubkey;
  const now = Date.now();
  const screenName = p.screenName;
  const previous = roster.get(peerId);
  if (previous && previous.pubkey !== pubkey && pubkeyIndex.get(previous.pubkey) === peerId)
    pubkeyIndex.delete(previous.pubkey);
  roster.set(peerId, { peerId, pubkey, screenName, lastSeen: now });
  pubkeyIndex.set(pubkey, peerId);
  knownPeers.set(pubkey, { screenName, lastSeen: now });
  notifyRoster();
  retryOutboxFor(peerId).catch((e) => console.error("[mail] retry on presence:", e));
}

function handlePeerLeave(peerId: string) {
  const rec = roster.get(peerId);
  if (!rec) return;
  roster.delete(peerId);
  let fallback: RosterRec | undefined;
  if (pubkeyIndex.get(rec.pubkey) === peerId) {
    fallback = [...roster.values()].find((entry) => entry.pubkey === rec.pubkey);
    if (fallback) pubkeyIndex.set(rec.pubkey, fallback.peerId);
    else pubkeyIndex.delete(rec.pubkey);
  }
  for (const [msgId, pending] of pendingAcks) {
    if (pending.target !== peerId) continue;
    clearTimeout(pending.timer);
    pendingAcks.delete(msgId);
  }
  notifyRoster();
  if (fallback)
    void retryOutboxFor(fallback.peerId).catch((e) =>
      console.error("[mail] retry after peer leave:", e),
    );
}

async function handleMail(payload: unknown, peerId: string) {
  if (!isSignedMailEnvelope(payload)) return;
  const envelope = payload;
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

function sendAckFor(msgId: string, peerId: string) {
  if (!actions) return;
  try {
    actions.sendAck({ msgId, ts: Date.now() }, peerId);
  } catch (e) {
    console.warn("[mail] sendAck threw:", e);
  }
}

async function handleAck(payload: unknown, _peerId: string) {
  if (!payload || typeof payload !== "object") return;
  const msgId = (payload as { msgId?: unknown }).msgId;
  if (typeof msgId !== "string") return;
  const pending = pendingAcks.get(msgId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingAcks.delete(msgId);
  try {
    await moveMessage(pending.outboxId, "Sent");
  } catch (e) {
    console.error("[mail] move to Sent failed:", e);
    return;
  }
  busEmit(TOPIC_SENT, { msgId });
  notifyOutbox();
}

// Resolve an envelope's recipient to a send target. Mail to your own
// address has no peer presence to wait on, so it routes to the network
// layer's SELF target, which loops it back through handleMail (Inbox) and
// the ack through handleAck (Outbox -> Sent) — the same path a peer takes.
function resolveTarget(toPubkey: string): MailTarget | null {
  if (toPubkey === currentIdentity().signingPubkey) return SELF;
  return pubkeyIndex.get(toPubkey) || null;
}

async function attemptDelivery(outboxId: string, envelope: SignedMailEnvelope) {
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
  pendingAcks.set(envelope.msgId, { timer, outboxId, target });
}

async function retryOutboxFor(peerId: string) {
  if (!actions) return;
  const rec = roster.get(peerId);
  if (!rec) return;
  const items = await findOutboxEnvelopes();
  for (const item of items) {
    if (!isSignedMailEnvelope(item.envelope)) continue;
    if (item.envelope.to !== rec.pubkey) continue;
    if (pendingAcks.has(item.envelope.msgId)) continue;
    attemptDelivery(item.id, item.envelope).catch((e) => console.error("[mail] retry:", e));
  }
}

export async function retryAllPending() {
  if (!actions) return;
  const items = await findOutboxEnvelopes();
  for (const item of items) {
    if (!isSignedMailEnvelope(item.envelope)) continue;
    if (pendingAcks.has(item.envelope.msgId)) continue;
    if (!resolveTarget(item.envelope.to)) continue;
    attemptDelivery(item.id, item.envelope).catch((e) => console.error("[mail] retry all:", e));
  }
}

export function registerKnownPeer(pubkey: string, screenName: string) {
  if (typeof pubkey !== "string" || pubkey.length === 0) return;
  const prev = knownPeers.get(pubkey);
  knownPeers.set(pubkey, {
    screenName: screenName || prev?.screenName || "",
    lastSeen: prev?.lastSeen || 0,
  });
  notifyRoster();
}
