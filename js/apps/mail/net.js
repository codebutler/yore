import { ensureOnline, getTrystero } from '../../network/index.js';
import { installPresenceProtocol } from '../../network/presence.js';
import { emit as busEmit } from '../../bus.js';
import { current as currentIdentity, loadOrCreate as loadIdentity } from './identity.js';
import { signEnvelope, verifyEnvelope } from './protocol.js';
import {
  ensureAllFolders,
  writeMessage,
  moveMessage,
  findInboxMsgIds,
  findOutboxEnvelopes,
  updateEnvelope,
} from './store.js';

const APP_ID = 'cb-mail';
const ROOM_ID = 'cb-mail-lobby';
const ACK_TIMEOUT_MS = 10_000;

export const TOPIC_RECEIVED = 'cb.mail.received';
export const TOPIC_SENT = 'cb.mail.sent';
export const TOPIC_ROSTER = 'cb.mail.roster.changed';
export const TOPIC_OUTBOX = 'cb.mail.outbox.changed';

let room = null;
let actions = null;
let presence = null;
let inboxMsgIds = null;
const roster = new Map();       // peerId → { pubkey, screenName, lastSeen }
const pubkeyIndex = new Map();  // pubkey → peerId
const knownPeers = new Map();   // pubkey → { screenName, lastSeen }
const pendingAcks = new Map();  // msgId → { timer, outboxId }

function notifyRoster() { busEmit(TOPIC_ROSTER); }
function notifyOutbox() { busEmit(TOPIC_OUTBOX); }

export function getRoster() {
  return [...roster.values()];
}

export function getKnownPeers() {
  return [...knownPeers.entries()].map(([pubkey, rec]) => ({ pubkey, ...rec }));
}

export function isOnline() {
  return !!room;
}

export async function start() {
  if (room) return;
  await loadIdentity();
  await ensureAllFolders();
  inboxMsgIds = await findInboxMsgIds();
  await ensureOnline();
  const trystero = getTrystero();
  room = trystero.joinRoom({ appId: APP_ID }, ROOM_ID);

  const [sendMail, recvMail] = room.makeAction('mail');
  const [sendAck, recvAck] = room.makeAction('ack');
  actions = { sendMail, sendAck };

  recvMail((payload, peerId) => handleMail(payload, peerId).catch(e => console.error('[mail] recv mail:', e)));
  recvAck((payload, peerId) => handleAck(payload, peerId).catch(e => console.error('[mail] recv ack:', e)));

  presence = installPresenceProtocol(room, {
    action: 'presence',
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

  room.onPeerLeave(handlePeerLeave);
  room.onPeerJoin((peerId) => {
    setTimeout(() => retryOutboxFor(peerId).catch(e => console.error('[mail] retry outbox:', e)), 250);
  });
}

export function stop() {
  if (presence) { try { presence.stop(); } catch {} presence = null; }
  if (room) { try { room.leave(); } catch {} room = null; }
  actions = null;
  roster.clear();
  pubkeyIndex.clear();
  for (const entry of pendingAcks.values()) clearTimeout(entry.timer);
  pendingAcks.clear();
  notifyRoster();
}

function handlePresence(payload, peerId) {
  if (!payload || typeof payload !== 'object') return;
  const { pubkey, screenName, ts } = payload;
  if (typeof pubkey !== 'string' || pubkey.length === 0) return;
  const now = Date.now();
  roster.set(peerId, { peerId, pubkey, screenName: String(screenName || ''), lastSeen: now });
  pubkeyIndex.set(pubkey, peerId);
  knownPeers.set(pubkey, { screenName: String(screenName || ''), lastSeen: now });
  notifyRoster();
  retryOutboxFor(peerId).catch(e => console.error('[mail] retry on presence:', e));
}

function handlePeerLeave(peerId) {
  const rec = roster.get(peerId);
  if (!rec) return;
  pubkeyIndex.delete(rec.pubkey);
  roster.delete(peerId);
  notifyRoster();
}

async function handleMail(envelope, peerId) {
  if (!envelope || typeof envelope !== 'object') return;
  if (typeof envelope.from !== 'string' || typeof envelope.to !== 'string') return;
  if (typeof envelope.msgId !== 'string') return;
  if (typeof envelope.sig !== 'string') return;
  const me = currentIdentity();
  if (envelope.to !== me.signingPubkey) return;
  const ok = await verifyEnvelope(envelope);
  if (!ok) {
    console.warn('[mail] signature failed from peer', peerId);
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
    readAt: null,
  };
  const { id } = await writeMessage('Inbox', stored);
  inboxMsgIds.add(envelope.msgId);
  if (envelope.fromName) {
    knownPeers.set(envelope.from, { screenName: envelope.fromName, lastSeen: Date.now() });
  }
  sendAckFor(envelope.msgId, peerId);
  busEmit(TOPIC_RECEIVED, { id, envelope: stored });
}

function sendAckFor(msgId, peerId) {
  if (!actions) return;
  try { actions.sendAck({ msgId, ts: Date.now() }, peerId); }
  catch (e) { console.warn('[mail] sendAck threw:', e); }
}

async function handleAck(payload, peerId) {
  if (!payload || typeof payload.msgId !== 'string') return;
  const pending = pendingAcks.get(payload.msgId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingAcks.delete(payload.msgId);
  try {
    await moveMessage(pending.outboxId, 'Sent');
  } catch (e) {
    console.error('[mail] move to Sent failed:', e);
    return;
  }
  busEmit(TOPIC_SENT, { msgId: payload.msgId });
  notifyOutbox();
}

export async function queueAndSend({ to, toName, subject, body }) {
  await loadIdentity();
  const me = currentIdentity();
  const envelope = {
    v: 1,
    msgId: cryptoMsgId(),
    from: me.signingPubkey,
    fromName: me.screenName,
    to,
    toName: toName || '',
    subject: subject || '',
    body: body || '',
    sentAt: Date.now(),
    attempts: 0,
    lastAttemptAt: 0,
  };
  envelope.sig = await signEnvelope(envelope, me.signingPrivateKey);
  const { id } = await writeMessage('Outbox', envelope);
  notifyOutbox();
  attemptDelivery(id, envelope).catch(e => console.error('[mail] attemptDelivery:', e));
  return { id, envelope };
}

function cryptoMsgId() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  return `${h.substr(0,8)}-${h.substr(8,4)}-${h.substr(12,4)}-${h.substr(16,4)}-${h.substr(20,12)}`;
}

async function attemptDelivery(outboxId, envelope) {
  if (!actions) return;
  if (pendingAcks.has(envelope.msgId)) return;
  const peerId = pubkeyIndex.get(envelope.to);
  if (!peerId) return;
  await updateEnvelope(outboxId, {
    attempts: (envelope.attempts || 0) + 1,
    lastAttemptAt: Date.now(),
  });
  try { actions.sendMail(envelope, peerId); }
  catch (e) {
    console.warn('[mail] sendMail threw:', e);
    return;
  }
  const timer = setTimeout(() => {
    pendingAcks.delete(envelope.msgId);
  }, ACK_TIMEOUT_MS);
  pendingAcks.set(envelope.msgId, { timer, outboxId });
}

async function retryOutboxFor(peerId) {
  if (!actions) return;
  const rec = roster.get(peerId);
  if (!rec) return;
  const items = await findOutboxEnvelopes();
  for (const item of items) {
    if (item.envelope.to !== rec.pubkey) continue;
    if (pendingAcks.has(item.envelope.msgId)) continue;
    attemptDelivery(item.id, item.envelope).catch(e => console.error('[mail] retry:', e));
  }
}

export async function retryAllPending() {
  if (!actions) return;
  const items = await findOutboxEnvelopes();
  for (const item of items) {
    if (pendingAcks.has(item.envelope.msgId)) continue;
    if (!pubkeyIndex.has(item.envelope.to)) continue;
    attemptDelivery(item.id, item.envelope).catch(e => console.error('[mail] retry all:', e));
  }
}

export function registerKnownPeer(pubkey, screenName) {
  if (typeof pubkey !== 'string' || pubkey.length === 0) return;
  const prev = knownPeers.get(pubkey);
  knownPeers.set(pubkey, {
    screenName: screenName || prev?.screenName || '',
    lastSeen: prev?.lastSeen || 0,
  });
  notifyRoster();
}

export function resolvePeerId(pubkey) {
  return pubkeyIndex.get(pubkey) || null;
}
