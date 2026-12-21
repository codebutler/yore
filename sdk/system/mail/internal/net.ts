import { recordLetter } from "./ledger.ts";
import { ensureOnline } from "../../yorenet.ts";
import { getTrystero, SELF, type InstrumentedRoom } from "../../yorenet/internal/fabric.ts";
import { installPresenceProtocol } from "../../presence/internal/protocol.ts";
import { emit as busEmit } from "../../bus.ts";
import {
  requireCurrent as currentIdentity,
  loadOrCreate as loadIdentity,
} from "../../identity/internal/keys.ts";
import {
  buildAckAsMe,
  checkAckAsMe,
  isSignedMailEnvelope,
  sealLetter,
  openLetterAsMe,
  inboxDisposition,
  upgradeOutboxLetter,
  type SignedMailEnvelope,
  type SealedLetter,
  type SignedAck,
} from "./protocol.ts";
import { mailNetDebug } from "./net-debug.ts";
import { inboxLetterKey, type StoredEnvelope } from "./mail-model.ts";
import { acceptHello, signHello } from "./presence.ts";
import {
  ensureAllFolders,
  writeMessage,
  moveMessage,
  findInboxLetters,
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
type MailRoom = Pick<InstrumentedRoom, "makeAction" | "onPeerLeave" | "onPeerJoin" | "leave">;
interface MailActions {
  sendMail: (envelope: SealedLetter, target?: MailTarget) => Promise<void>;
  sendAck: (payload: SignedAck, target?: MailTarget) => Promise<void>;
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
  timer: ReturnType<typeof setTimeout> | null;
  outboxId: string;
  target: MailTarget;
  to: string;
  letterSig: string;
}

let room: MailRoom | null = null;
let actions: MailActions | null = null;
// Async delivery can resume after stop() has cleared the action handles.
function currentActions(): MailActions | null {
  return actions;
}
let presence: { stop: () => void } | null = null;
let inboxLetters: Map<string, StoredEnvelope> | null = null;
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
  inboxLetters = await findInboxLetters();
  await ensureOnline();
  const trystero = getTrystero();
  const joinedRoom = trystero.joinRoom({ appId: APP_ID }, ROOM_ID);
  room = joinedRoom;
  const seenHellos = new Map<string, number>(); // scoped to this room join
  const warnedClockSkew = new Set<string>();
  const warnedOldBuild = new Set<string>();

  const [sendMail, recvMail] = joinedRoom.makeAction("mail");
  const [sendAck, recvAck] = joinedRoom.makeAction("ack");
  actions = { sendMail, sendAck };

  recvMail((payload: unknown, peerId: string) =>
    handleMail(payload, peerId).catch((e: unknown) => {
      console.error("[mail] recv mail:", e);
    }),
  );
  recvAck((payload: unknown, peerId: string) =>
    handleAck(payload, peerId).catch((e: unknown) => {
      console.error("[mail] recv ack:", e);
    }),
  );

  presence = installPresenceProtocol(joinedRoom, {
    action: "presence",
    build: () => signHello(currentIdentity(), trystero.selfId, ROOM_ID),
    recv: (payload, peerId) => {
      void handlePresence(
        payload,
        peerId,
        joinedRoom,
        seenHellos,
        warnedClockSkew,
        warnedOldBuild,
      ).catch((e: unknown) => {
        console.error("[mail] recv presence:", e);
      });
    },
  });

  joinedRoom.onPeerLeave(handlePeerLeave);
  joinedRoom.onPeerJoin((peerId) => {
    setTimeout(() => {
      retryOutboxFor(peerId).catch((e: unknown) => {
        console.error("[mail] retry outbox:", e);
      });
    }, 250);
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
      // Fabric retains this exact completion in leavingRooms; stop stays synchronous.
      // oxlint-disable-next-line typescript/no-floating-promises
      room.leave();
    } catch {}
    room = null;
  }
  actions = null;
  roster.clear();
  pubkeyIndex.clear();
  for (const entry of pendingAcks.values()) if (entry.timer) clearTimeout(entry.timer);
  pendingAcks.clear();
  notifyRoster();
}

async function handlePresence(
  payload: unknown,
  peerId: string,
  joinedRoom: MailRoom,
  seenHellos: Map<string, number>,
  warnedClockSkew: Set<string>,
  warnedOldBuild: Set<string>,
) {
  const p = await acceptHello(
    payload,
    peerId,
    ROOM_ID,
    seenHellos,
    Date.now(),
    warnedClockSkew,
    warnedOldBuild,
  );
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
  retryOutboxFor(peerId).catch((e: unknown) => {
    console.error("[mail] retry on presence:", e);
  });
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
    if (pending.timer) clearTimeout(pending.timer);
    pendingAcks.delete(msgId);
  }
  notifyRoster();
  if (fallback)
    void retryOutboxFor(fallback.peerId).catch((e: unknown) => {
      console.error("[mail] retry after peer leave:", e);
    });
}

async function handleMail(payload: unknown, peerId: string) {
  const me = currentIdentity();
  const opened = await openLetterAsMe(payload, me.signingPubkey);
  if ("reject" in opened) {
    mailNetDebug("rejected letter", {
      reason: opened.reject,
      peerId,
      ...(opened.detail ? { detail: opened.detail } : {}),
    });
    return;
  }
  const envelope = opened.inner;
  mailNetDebug("open", {
    from: envelope.from.slice(0, 12),
    msgId: envelope.msgId,
    bytes: opened.bytes,
  });
  if (!inboxLetters) inboxLetters = await findInboxLetters();
  const letterKey = inboxLetterKey(envelope.from, envelope.msgId);
  const disposition = await inboxDisposition(inboxLetters.get(letterKey), envelope);
  if (disposition === "collision") {
    mailNetDebug("rejected letter", { reason: "msgId collision", peerId });
    return;
  }
  if (disposition === "reack") {
    await sendAckFor(envelope, peerId);
    return;
  }
  const stored = { ...envelope, receivedAt: Date.now(), readAt: undefined };
  const { id } = await writeMessage("Inbox", stored);
  // Opened for this desktop and its proof checked (openLetterAsMe): the
  // service filed it, so its card may be drawn (previews.ts).
  if (envelope.proof) recordLetter(id, "received", envelope.proof.signature);
  inboxLetters.set(letterKey, stored);
  if (envelope.fromName) {
    knownPeers.set(envelope.from, { screenName: envelope.fromName, lastSeen: Date.now() });
  }
  await sendAckFor(envelope, peerId);
  busEmit(TOPIC_RECEIVED, { id, envelope: stored });
}

async function sendAckFor(envelope: SignedMailEnvelope, peerId: string) {
  if (!actions) return;
  try {
    const ack = await buildAckAsMe(envelope);
    const current = currentActions();
    if (!current) return;
    // Fabric's wrappedSend catches native send rejection; keep received-event timing.
    // oxlint-disable-next-line typescript/no-floating-promises
    current.sendAck(ack, peerId);
    mailNetDebug("ack sent", { msgId: envelope.msgId });
  } catch (e) {
    console.warn("[mail] sendAck threw:", e);
  }
}

async function handleAck(payload: unknown, peerId: string) {
  const msgId =
    payload &&
    typeof payload === "object" &&
    typeof (payload as { msgId?: unknown }).msgId === "string"
      ? (payload as { msgId: string }).msgId
      : "";
  const pending = pendingAcks.get(msgId);
  const verdict = await checkAckAsMe(payload, peerId, pending, currentIdentity().signingPubkey);
  if (verdict !== "ok") {
    mailNetDebug("rejected ack", { reason: verdict, msgId, peerId });
    return;
  }
  if (!pending || pendingAcks.get(msgId) !== pending) return;
  if (pending.timer) clearTimeout(pending.timer);
  pendingAcks.delete(msgId);
  try {
    await moveMessage(pending.outboxId, "Sent");
  } catch (e) {
    console.error("[mail] move to Sent failed:", e);
    return;
  }
  mailNetDebug("ack accepted", { msgId });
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
  const joinedRoom = room;
  if (!actions || !joinedRoom || pendingAcks.has(envelope.msgId)) return;
  const target = resolveTarget(envelope.to);
  if (!target) return;
  const pending: PendingAck = {
    timer: null,
    outboxId,
    target,
    to: envelope.to,
    letterSig: envelope.sig,
  };
  pendingAcks.set(envelope.msgId, pending);
  let failure = "upgrade failed";
  try {
    let outgoing = envelope;
    if (envelope.v === 1) {
      const me = currentIdentity();
      outgoing = await upgradeOutboxLetter(envelope, me.signingPubkey, me.signingPrivateKey);
      if (!currentActions() || room !== joinedRoom || pendingAcks.get(envelope.msgId) !== pending)
        return;
      if (
        !(await updateEnvelope(outboxId, {
          v: 2,
          fromName: undefined,
          toName: undefined,
          kind: undefined,
          sig: outgoing.sig,
          proof: outgoing.proof,
        }))
      )
        throw new Error("Outbox letter disappeared during upgrade");
      pending.letterSig = outgoing.sig;
      mailNetDebug("upgraded stored letter", { msgId: envelope.msgId });
    } else if (envelope.v !== 2 || !envelope.proof) {
      mailNetDebug("rejected stored letter", { reason: "proof required", msgId: envelope.msgId });
      pendingAcks.delete(envelope.msgId);
      return;
    }
    if (!currentActions() || room !== joinedRoom || pendingAcks.get(envelope.msgId) !== pending)
      return;
    failure = "seal failed";
    const sealed = await sealLetter(outgoing);
    mailNetDebug("seal", {
      msgId: envelope.msgId,
      to: envelope.to.slice(0, 12),
      bytes: Math.floor((sealed.ct.length * 3) / 4),
    });
    if (!currentActions() || room !== joinedRoom || pendingAcks.get(envelope.msgId) !== pending)
      return;
    failure = "delivery failed";
    await updateEnvelope(outboxId, {
      attempts: (envelope.attempts || 0) + 1,
      lastAttemptAt: Date.now(),
    });
    const current = currentActions();
    if (!current || room !== joinedRoom || pendingAcks.get(envelope.msgId) !== pending) return;
    pending.timer = setTimeout(() => {
      if (pendingAcks.get(envelope.msgId) === pending) pendingAcks.delete(envelope.msgId);
    }, ACK_TIMEOUT_MS);
    // Fabric's wrappedSend catches native send rejection; keep retry completion timing.
    // oxlint-disable-next-line typescript/no-floating-promises
    current.sendMail(sealed, target);
    mailNetDebug("send", { msgId: envelope.msgId, target: String(target) });
  } catch (e) {
    mailNetDebug(failure, { msgId: envelope.msgId });
    console.warn("[mail] sealed delivery failed:", e);
    if (pending.timer) clearTimeout(pending.timer);
    if (pendingAcks.get(envelope.msgId) === pending) pendingAcks.delete(envelope.msgId);
  }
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
    attemptDelivery(item.id, item.envelope).catch((e: unknown) => {
      console.error("[mail] retry:", e);
    });
  }
}

export async function retryAllPending() {
  if (!actions) return;
  const items = await findOutboxEnvelopes();
  for (const item of items) {
    if (!isSignedMailEnvelope(item.envelope)) continue;
    if (pendingAcks.has(item.envelope.msgId)) continue;
    if (!resolveTarget(item.envelope.to)) continue;
    attemptDelivery(item.id, item.envelope).catch((e: unknown) => {
      console.error("[mail] retry all:", e);
    });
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
