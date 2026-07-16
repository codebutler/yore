// Chat-room state & coordination logic. A "room" is keyed by slug. We
// own its Trystero room handle (via net.js), the member roster (live
// presence within the room), the latest topic, room-meta (founder + ops),
// password (for private rooms), and an event bus for the view layer.

import { joinChatRoom, leaveChatRoom, sign, verify, newMsgId } from "../../buzz/net.ts";
import { current as currentIdentity } from "../../identity.js";
import { addMessage, messagesFor, getRoomMeta, setRoomMeta } from "./storage.ts";
import { passwordKey, encryptWithKey, decryptWithKey } from "../../buzz/protocol.ts";
import { isCurated, curatedOwner } from "./curated-rooms.ts";
import { setRoomList } from "../../buzz/presence.ts";
import { messageDing } from "../../buzz/sounds.ts";
import { installPresenceProtocol } from "../../network/presence.js";
import { emit as busEmit } from "../../bus.js";

const rooms = new Map(); // slug -> RoomState

function slugify(name: string) {
  return name
    .toLowerCase()
    .replace(/^#+/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function scopeFor(slug: string) {
  return "room:" + slug;
}

async function loadOrCreateMeta(slug: string) {
  let meta = await getRoomMeta(slug);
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

function isOwnerOrOp(meta: { founderPubkey: any; ops: any; }, pubkey: any) {
  if (!meta) return false;
  if (meta.founderPubkey === pubkey) return true;
  return (meta.ops || []).includes(pubkey);
}

async function tryDecryptRoomMsg(state: { password: any; slug: any; }, payload: any) {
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
function busEventFor(slug: any, event: string, data: { fromSelf: any; body: { action: any; text: any; }; screenName: any; kind: string; }) {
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

function emit(state: { slug: any; listeners: any; }, event: string, data: { kind?: string; pubkey?: any; screenName?: any; fromPubkey?: any; body?: any; ts?: any; msgId?: any; text?: any; fromSelf?: boolean; local?: boolean; setterPubkey?: any; targetPubkey?: any; reason?: string; signerPubkey?: any; }) {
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

// Mirror a locally-typed line onto the bus as buzz.input (mIRC's ON INPUT).
// Fires for every send, alias lines included, before the message goes out —
// nick is the local user so scripts can attribute it.
export function emitInput(slug: string, text: string) {
  const id = currentIdentity();
  busEmit("buzz.input", { chan: slug, nick: id?.screenName ?? "", text });
}

export function onRoomEvent(slug: string, fn: (event: string, data: any) => void) {
  const state = rooms.get(slug);
  if (!state) return () => {};
  state.listeners.add(fn);
  return () => state.listeners.delete(fn);
}

export function roomMembers(slug: string) {
  const state = rooms.get(slug);
  if (!state) return [];
  return [...state.members.values()];
}

export function roomTopic(slug: string) {
  const state = rooms.get(slug);
  return state?.meta?.latestTopic || null;
}

export function roomMeta(slug: any) {
  const state = rooms.get(slug);
  return state?.meta || null;
}

export function isInRoom(slug: string) {
  return rooms.has(slug);
}

export async function joinRoom(slug: string, password = null) {
  slug = slug.startsWith("#") ? slug : slugify(slug);
  if (rooms.has(slug)) return rooms.get(slug);

  const entry = await joinChatRoom(slug);
  const meta = await loadOrCreateMeta(slug);

  const state = {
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

  // Install the shared presence protocol: targeted hello on each
  // peer-join (so freshly-joined peers see us within ms), retry
  // broadcasts as a safety net, and a heartbeat backstop. recv is
  // wired by wireActions above through entry.actions.recvPresence,
  // so we just provide build.
  state.presence = installPresenceProtocol(state.entry.room, {
    action: "presence",
    build: async () => {
      const id = currentIdentity();
      const payload = {
        pubkey: id.signingPubkey,
        screenName: id.screenName,
        ts: Date.now(),
      };
      const sig = await sign(payload, id.signingPrivateKey);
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

async function broadcastRoomPresence(state: { entry: { actions: { sendPresence: (arg0: { sig: string; pubkey: any; screenName: any; ts: number; leaving: true; }) => any; }; }; }, leaving = false) {
  const id = currentIdentity();
  const payload = {
    pubkey: id.signingPubkey,
    screenName: id.screenName,
    ts: Date.now(),
    leaving: leaving || undefined,
  };
  const sig = await sign(payload, id.signingPrivateKey);
  try {
    await state.entry.actions.sendPresence({ ...payload, sig });
  } catch {}
}

async function requestBackfill(state: { slug: any; entry: any; meta?: unknown; password?: any; members?: Map<any, any>; listeners?: Set<unknown>; pendingFounderClaim?: any; receivedAnyBackfill?: boolean; }) {
  const id = currentIdentity();
  const sc = scopeFor(state.slug);
  const msgs = await messagesFor(sc, { limit: 1 });
  const sinceTs = msgs.length > 0 ? msgs[msgs.length - 1].ts : 0;
  const payload = { sinceTs, requesterPubkey: id.signingPubkey, ts: Date.now() };
  const sig = await sign(payload, id.signingPrivateKey);
  try {
    await state.entry.actions.sendBackfillReq({ ...payload, sig });
  } catch {}
}

async function maybeClaimFounder(state: { slug: any; entry: any; meta: any; password?: any; members?: Map<any, any>; listeners?: Set<unknown>; pendingFounderClaim?: any; receivedAnyBackfill?: boolean; }) {
  if (state.meta.founderPubkey) return; // somebody answered
  const id = currentIdentity();
  const payload = {
    founderPubkey: id.signingPubkey,
    ops: [id.signingPubkey],
    createdTs: Date.now(),
  };
  const sig = await sign(payload, id.signingPrivateKey);
  const rec = { ...payload, sig };
  state.meta = { ...state.meta, ...payload };
  await setRoomMeta(state.slug, state.meta);
  try {
    await state.entry.actions.sendRoomMeta(rec);
  } catch {}
  emit(state, "meta");
}

async function handlePresence(state: { members: { values: () => any; get: (arg0: any) => any; delete: (arg0: any) => void; set: (arg0: any, arg1: { pubkey: any; screenName: any; ts: any; }) => void; }; }, payload: { [x: string]: any; sig: any; pubkey?: any; }, peerId: any) {
  if (!payload || !payload.sig || !payload.pubkey) return;
  const { sig, ...inner } = payload;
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

async function handleChat(state: { password: any; meta: { mutedPubkeys: any; }; slug: any; }, payload: any, _peerId: any) {
  if (!payload) return;
  // Private rooms wrap inside encrypted envelope, but the outer envelope
  // is still signed.
  const envelope = payload;
  let inner = envelope;
  if (state.password && envelope.iv) {
    const decrypted = await tryDecryptRoomMsg(state, envelope);
    if (!decrypted) return; // can't decrypt — flag the room as private if not already
    inner = decrypted;
  }
  if (!inner.sig || !inner.fromPubkey) return;
  const sigCopy = inner.sig;
  delete inner.sig;
  const ok = await verify(inner, sigCopy, inner.fromPubkey);
  if (!ok) return;
  // Honor mute list.
  if ((state.meta.mutedPubkeys || []).includes(inner.fromPubkey)) return;

  const sc = scopeFor(state.slug);
  await addMessage(sc, inner.ts, {
    msgId: inner.msgId,
    direction: "in",
    fromPubkey: inner.fromPubkey,
    body: inner.body,
    screenName: inner.screenName,
  });
  emit(state, "message", {
    fromPubkey: inner.fromPubkey,
    screenName: inner.screenName,
    body: inner.body,
    ts: inner.ts,
    msgId: inner.msgId,
  });
  await messageDing();
}

async function handleTopic(state: { meta: { latestTopic: any; }; slug: any; }, payload: { [x: string]: any; sig: any; }) {
  if (!payload || !payload.sig) return;
  const { sig, ...inner } = payload;
  const ok = await verify(inner, sig, inner.setterPubkey);
  if (!ok) return;
  if (!isOwnerOrOp(state.meta, inner.setterPubkey)) return;
  state.meta.latestTopic = inner.text;
  await setRoomMeta(state.slug, state.meta);
  emit(state, "topic", inner);
}

async function handleKick(state: { meta: { mutedPubkeys: any[]; }; slug: any; }, payload: { [x: string]: any; sig: any; }) {
  if (!payload || !payload.sig) return;
  const { sig, ...inner } = payload;
  const ok = await verify(inner, sig, inner.signerPubkey);
  if (!ok) return;
  if (!isOwnerOrOp(state.meta, inner.signerPubkey)) return;
  state.meta.mutedPubkeys = [...new Set([...(state.meta.mutedPubkeys || []), inner.targetPubkey])];
  await setRoomMeta(state.slug, state.meta);
  emit(state, "kick", inner);
  const id = currentIdentity();
  if (inner.targetPubkey === id.signingPubkey) {
    emit(state, "kicked-self", inner);
  }
}

async function handleBackfillReq(state: { slug: any; meta: { founderPubkey: any; ops: any; createdTs: any; latestTopic: any; }; entry: { actions: { sendBackfillResp: (arg0: { messages: any; roomMeta: { founderPubkey: any; ops: any; createdTs: any; }; topic: any; ts: number; }, arg1: any) => any; }; }; }, payload: { [x: string]: any; sig: any; }, peerId: any) {
  if (!payload || !payload.sig) return;
  const { sig, ...inner } = payload;
  const ok = await verify(inner, sig, inner.requesterPubkey);
  if (!ok) return;
  const sc = scopeFor(state.slug);
  const all = await messagesFor(sc, { limit: 100 });
  const cutoff = Date.now() - 24 * 3_600_000;
  const recent = all.filter((m: { ts: number; }) => m.ts >= cutoff && m.ts > (inner.sinceTs || 0));
  const resp = {
    messages: recent.map((m: { msgId: any; ts: any; fromPubkey: any; screenName: any; body: any; }) => ({
      msgId: m.msgId,
      ts: m.ts,
      fromPubkey: m.fromPubkey,
      screenName: m.screenName,
      body: m.body,
    })),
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

async function handleBackfillResp(state: { receivedAnyBackfill: boolean; meta: { founderPubkey: any; ops: any; createdTs: any; latestTopic: any; }; slug: any; }, payload: { roomMeta: { founderPubkey: any; ops: any[]; createdTs: any; }; topic: any; messages: any; }, _peerId: any) {
  if (!payload) return;
  state.receivedAnyBackfill = true;
  if (payload.roomMeta && !state.meta.founderPubkey) {
    state.meta.founderPubkey = payload.roomMeta.founderPubkey;
    state.meta.ops = payload.roomMeta.ops || [payload.roomMeta.founderPubkey];
    state.meta.createdTs = payload.roomMeta.createdTs;
    await setRoomMeta(state.slug, state.meta);
    emit(state, "meta");
  }
  if (payload.topic && !state.meta.latestTopic) {
    state.meta.latestTopic = payload.topic;
    await setRoomMeta(state.slug, state.meta);
    emit(state, "topic", { text: payload.topic });
  }
  const sc = scopeFor(state.slug);
  const existing = await messagesFor(sc, { limit: 200 });
  const have = new Set(existing.map((m: { msgId: any; }) => m.msgId));
  for (const m of payload.messages || []) {
    if (have.has(m.msgId)) continue;
    await addMessage(sc, m.ts, {
      msgId: m.msgId,
      direction: "in",
      fromPubkey: m.fromPubkey,
      body: m.body,
      screenName: m.screenName,
    });
  }
  emit(state, "history-loaded");
}

async function handleRoomMeta(state: { meta: { isCurated: any; founderPubkey: any; ops: any; createdTs: any; }; pendingFounderClaim: { founderPubkey: any; }; slug: any; }, payload: { [x: string]: any; sig: any; }) {
  if (!payload || !payload.sig) return;
  const { sig, ...inner } = payload;
  // For curated rooms, only the hardcoded owner's signed metas matter; we
  // don't accept rewrites.
  if (state.meta.isCurated) return;
  // A meta is "first valid claim" until established. Once established,
  // updates must come from a current op.
  if (!state.meta.founderPubkey) {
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

async function wireActions(state: { slug: any; entry: any; meta?: unknown; password?: any; members: any; listeners?: Set<unknown>; pendingFounderClaim?: any; receivedAnyBackfill?: boolean; }) {
  const a = state.entry.actions;
  a.recvPresence((p: any, peerId: any) => handlePresence(state, p, peerId));
  a.recvChat((p: any, peerId: any) => handleChat(state, p, peerId));
  a.recvTopic((p: any) => handleTopic(state, p));
  a.recvKick((p: any) => handleKick(state, p));
  a.recvBackfillReq((p: any, peerId: any) => handleBackfillReq(state, p, peerId));
  a.recvBackfillResp((p: any, peerId: any) => handleBackfillResp(state, p, peerId));
  a.recvRoomMeta((p: any) => handleRoomMeta(state, p));
  state.entry.room.onPeerJoin((peerId: any) => {
    console.log("[Buzz] room", state.slug, "peer joined:", peerId);
    // Targeted hello + retries + heartbeat all handled by the presence
    // protocol installed in joinRoom — no manual rebroadcast needed.
  });
  state.entry.room.onPeerLeave((peerId: any) => {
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

export async function sendChatMessage(slug: string, text: any, style = {}) {
  const state = rooms.get(slug);
  if (!state) return;
  const id = currentIdentity();
  const body = { text };
  if (style.action) body.action = true;
  if (style.bold) body.style = { ...body.style, bold: true };
  if (style.italic) body.style = { ...body.style, italic: true };
  if (style.underline) body.style = { ...body.style, underline: true };
  if (style.color) body.style = { ...body.style, color: style.color };
  const msgId = newMsgId();
  const ts = Date.now();
  const inner = {
    msgId,
    ts,
    fromPubkey: id.signingPubkey,
    screenName: id.screenName,
    body,
  };
  const sig = await sign(inner, id.signingPrivateKey);
  inner.sig = sig;
  /** @type {any} */
  let payload: any = inner;
  if (state.password) {
    const key = await passwordKey(state.password, state.slug);
    payload = await encryptWithKey(inner, key);
  }
  const sc = scopeFor(slug);
  await addMessage(sc, ts, {
    msgId,
    direction: "out",
    fromPubkey: id.signingPubkey,
    body,
    screenName: id.screenName,
  });
  emit(state, "message", {
    fromPubkey: id.signingPubkey,
    screenName: id.screenName,
    body,
    ts,
    msgId,
    fromSelf: true,
  });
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
export async function localEcho(slug: any, text: any) {
  const state = rooms.get(slug);
  if (!state) return;
  const id = currentIdentity();
  const body = { text, style: { italic: true } };
  const msgId = newMsgId();
  const ts = Date.now();
  const sc = scopeFor(slug);
  await addMessage(sc, ts, {
    msgId,
    direction: "out",
    fromPubkey: id.signingPubkey,
    body,
    screenName: id.screenName,
    local: true,
  });
  emit(state, "message", {
    fromPubkey: id.signingPubkey,
    screenName: id.screenName,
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
  const id = currentIdentity();
  if (!isOwnerOrOp(state.meta, id.signingPubkey)) return false;
  const inner = { text, ts: Date.now(), setterPubkey: id.signingPubkey };
  const sig = await sign(inner, id.signingPrivateKey);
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
  const id = currentIdentity();
  if (!isOwnerOrOp(state.meta, id.signingPubkey)) return false;
  const inner = { targetPubkey, reason, ts: Date.now(), signerPubkey: id.signingPubkey };
  const sig = await sign(inner, id.signingPrivateKey);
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

export { slugify };
