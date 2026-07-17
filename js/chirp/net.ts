// js/chirp/net.js
// Chirp's networking. Joins the dedicated `cb-feed` Trystero room and is
// the only Chirp module that touches Trystero.
//
// Live tier: `post()` broadcasts a signed event; peers receive it on the
// `evt` action, verify + cache it, and surface it via onEvent — the
// Firehose updates with no polling.
// Durable tier: presence (`hello`) builds a roster of reachable authors;
// `feedReq`/`feedResp` let a follower backfill a peer's timeline on
// reconnect. `eventPush` (used by later phases for replies/mentions) is
// wired here too.
//
// Action names must fit Trystero's 12-byte limit: evt, hello, freq, fresp, push.

import { ensureOnline, getTrystero, noteActivity } from "../network/index.ts";
import { loadOrCreate, current, bytesToHex } from "../identity.ts";
import {
  makeEvent,
  verifyEvent,
  ROOM,
  APP_ID,
  EVENT_KINDS,
  parseMentions,
  sanitizeProfile,
} from "./protocol.ts";
import { now } from "../time.ts";
import {
  putSeen,
  putMyEvent,
  getMyEventsSince,
  getMedia,
  putMedia,
  putRelayEvent,
  getRelayEventsByAuthorSince,
  getAllRelayEvents,
  getRelayMedia,
  putRelayMedia,
  getRelayEnabled,
  setRelayEnabled,
  putProfile,
  getProfile,
  searchRelay,
} from "./store.ts";
import { getBlocks, TOPIC_BLOCKS_CHANGED } from "./lists.ts";
import { on as busOn } from "../bus.ts";
import type { ChirpEvent, ProfileEvent, RosterEntry } from "../apps/chirp/store.js";
import type { MediaRec } from "./store.ts";

async function hashBlobBytes(blob: Blob) {
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return bytesToHex(new Uint8Array(digest));
}

// Loose structural shape of the Trystero room + its action pairs — this
// module only ever calls these members, so a narrow local interface (rather
// than importing Trystero's full types) is the right level of typing here.
type ChirpAction<T = unknown> = [
  (data: T, peerId?: string, metadata?: unknown) => void,
  (fn: (data: T, peerId: string, metadata?: unknown) => void) => void,
];
interface ChirpRoom {
  onPeerJoin: (fn: (peerId: string) => void) => void;
  onPeerLeave?: (fn: (peerId: string) => void) => void;
  leave: () => void;
  makeAction: <T = unknown>(name: string) => ChirpAction<T>;
}
interface ChirpActions {
  sendEvt: (event: ChirpEvent | ProfileEvent, peerId?: string) => void;
  sendHello: (
    payload: { pubkey?: string; screenName: string; serving: boolean },
    peerId?: string,
  ) => void;
  sendFreq: (payload: { reqId: string; sinceTs: number; author?: string }, peerId?: string) => void;
  sendFresp: (payload: { reqId: string; events: ChirpEvent[] }, peerId?: string) => void;
  sendPush: (event: ChirpEvent, peerId?: string) => void;
  sendMreq: (payload: { hash: string }, peerId?: string) => void;
  sendMresp: (
    data: Uint8Array,
    peerId: string | undefined,
    meta: { hash: string; mime: string; w?: number; h?: number },
  ) => void;
  sendSreq: (payload: { reqId: string; q: string }, peerId?: string) => void;
  sendSresp: (payload: { reqId: string; events: ChirpEvent[] }, peerId?: string) => void;
}
interface RosterRec extends RosterEntry {
  peerId: string;
  serving: boolean;
}
interface PendingReq {
  resolve: (n: number) => void;
  events: ChirpEvent[];
}
interface PendingMedia {
  resolve?: (rec: MediaRec | null) => void;
  waiters: ((rec: MediaRec | null) => void)[];
}
interface PendingSearch {
  collected: ChirpEvent[];
  seenIds: Set<string>;
  onResult?: (e: ChirpEvent) => void;
}

let blockSet = new Set<string>();
let blocksOff: (() => void) | null = null; // unsubscribe for the TOPIC_BLOCKS_CHANGED listener
async function refreshBlocks() {
  blockSet = new Set((await getBlocks()).map((b: { pubkey: string }) => b.pubkey));
}

let room: ChirpRoom | null = null;
let actions: ChirpActions | null = null;
let started = false;
// "Be a relay" mode: when on, ingest persists EVERY verified event into the
// aggregated relay store and the host answers feedReq for any author (not
// just its own posts), giving followers offline catch-up. Persisted so a
// relay resumes serving after reload. onRelayChange notifies the UI for stats.
let relayMode = false;
let onRelayChange: (() => void) | null = null;
let handlers: {
  onEvent: ((e: ChirpEvent) => void) | null | undefined;
  onRoster: ((r: RosterEntry[]) => void) | null | undefined;
  onProfile: ((e: ProfileEvent) => void) | null | undefined;
} = { onEvent: null, onRoster: null, onProfile: null };
// My own latest signed profile event, rebroadcast to peers as they join so a
// newcomer learns my avatar/bio without waiting for me to edit it again.
let myProfileEvent: ProfileEvent | null = null;
const roster = new Map<string, RosterRec>(); // peerId -> { peerId, pubkey, screenName }
const pubkeyToPeer = new Map<string, string>(); // pubkey -> peerId
const pendingReq = new Map<string, PendingReq>(); // reqId -> { resolve, events: [] }
const pendingMedia = new Map<string, PendingMedia>(); // hash -> { resolve, waiters: [] }
const pendingSearch = new Map<string, PendingSearch>(); // reqId -> { collected, seenIds, onResult } (global search)

// current() is null until loadOrCreate() resolves; the authoring entry
// points below all run after start() has awaited it, so a missing identity
// is a programming error worth failing loudly on.
function requireIdentity() {
  const c = current();
  if (!c) throw new Error("identity not loaded");
  return c;
}

export function MY_PUBKEY() {
  const c = current();
  return c ? c.signingPubkey : null;
}

export function getRoster(): RosterRec[] {
  return [...roster.values()];
}

export async function start(
  opts: {
    onEvent?: (e: ChirpEvent) => void;
    onRoster?: (r: RosterEntry[]) => void;
    onProfile?: (e: ProfileEvent) => void;
  } = {},
) {
  const { onEvent, onRoster, onProfile } = opts;
  handlers = { onEvent, onRoster, onProfile };
  if (started) return;
  await ensureOnline();
  await loadOrCreate();
  const pubkey = MY_PUBKEY();
  myProfileEvent = pubkey ? await getProfile(pubkey) : null;
  await refreshBlocks();
  relayMode = await getRelayEnabled();
  blocksOff = busOn(TOPIC_BLOCKS_CHANGED, () => refreshBlocks());
  const trystero = getTrystero();
  room = trystero.joinRoom({ appId: APP_ID }, ROOM) as unknown as ChirpRoom;
  actions = setupActions(room!);
  started = true;
  broadcastHello();
  room!.onPeerJoin((peerId: string) => {
    broadcastHello();
    // Hand the newcomer my current profile (avatar/bio/links) so they can
    // render me richly straight away, not only after my next edit.
    if (myProfileEvent) actions?.sendEvt(myProfileEvent, peerId);
  });
}

export async function stop() {
  if (room) {
    try {
      room.leave();
    } catch {}
  }
  room = null;
  actions = null;
  started = false;
  if (blocksOff) {
    blocksOff();
    blocksOff = null;
  }
  roster.clear();
  pubkeyToPeer.clear();
  pendingReq.clear();
  pendingMedia.clear();
  pendingSearch.clear();
  myProfileEvent = null;
}

function setupActions(r: ChirpRoom): ChirpActions {
  const [sendEvt, recvEvt] = r.makeAction<ChirpEvent | ProfileEvent>("evt");
  const [sendHello, recvHello] = r.makeAction<{
    pubkey?: string;
    screenName: string;
    serving: boolean;
  }>("hello");
  const [sendFreq, recvFreq] = r.makeAction<{ reqId: string; sinceTs: number; author?: string }>(
    "freq",
  );
  const [sendFresp, recvFresp] = r.makeAction<{ reqId: string; events: ChirpEvent[] }>("fresp");
  const [sendPush, recvPush] = r.makeAction<ChirpEvent>("push");

  recvEvt(async (event: ChirpEvent | ProfileEvent, _peerId: string) => {
    await ingest(event);
  });

  recvHello((hello: { pubkey?: string; screenName: string; serving: boolean }, peerId: string) => {
    if (!hello || typeof hello.pubkey !== "string" || !/^[0-9a-f]{64}$/.test(hello.pubkey)) return;
    const rec: RosterRec = {
      peerId,
      pubkey: hello.pubkey,
      screenName: hello.screenName || "",
      serving: hello.serving === true,
    };
    roster.set(peerId, rec);
    pubkeyToPeer.set(hello.pubkey, peerId);
    handlers.onRoster?.(getRoster());
    // If we're a relay and this peer just announced, push any cached events
    // that target them (replies/likes/reposts of their posts) they missed
    // while offline.
    if (relayMode) reserveTargetedTo(hello.pubkey, peerId);
  });

  recvFreq(async (payload: { reqId: string; sinceTs: number; author?: string }, peerId: string) => {
    const { reqId, sinceTs, author } = payload || {};
    const since = typeof sinceTs === "number" ? sinceTs : 0;
    let events: ChirpEvent[];
    if (author && author !== MY_PUBKEY()) {
      // A backfill request for some OTHER author — only a relay can answer it.
      events = relayMode ? await getRelayEventsByAuthorSince(author, since) : [];
    } else {
      events = await getMyEventsSince(since);
    }
    sendFresp({ reqId, events }, peerId);
  });

  recvFresp(async (payload: { reqId: string; events: ChirpEvent[] }) => {
    noteActivity();
    const { reqId, events } = payload || {};
    const pend = pendingReq.get(reqId);
    if (!pend) return;
    for (const ev of events || []) {
      if (!(await verifyEvent(ev as unknown as Record<string, unknown>))) continue;
      // Backfilled timelines carry the author's profile event too — route it
      // to the profiles store, not the post feed.
      if (ev.kind === EVENT_KINDS.PROFILE) {
        const clean = {
          ...ev,
          ...sanitizeProfile(ev as unknown as Record<string, unknown>),
        } as unknown as ProfileEvent;
        if (await putProfile(clean)) handlers.onProfile?.(clean);
        continue;
      }
      if (blockSet.has(ev.author)) continue;
      await putSeen(ev);
      handlers.onEvent?.(ev);
      pend.events.push(ev);
    }
    pend.resolve(pend.events.length);
    pendingReq.delete(reqId);
  });

  recvPush(async (event: ChirpEvent) => {
    await ingest(event); // later phases: replies/mentions targeted at us
  });

  const [sendMreq, recvMreq] = r.makeAction<{ hash: string }>("mreq");
  const [sendMresp, recvMresp] = r.makeAction<Uint8Array>("mresp");

  recvMreq(async (payload: { hash: string }, peerId: string) => {
    const hash = payload && payload.hash;
    if (typeof hash !== "string") return;
    // Serve from our own cache, or — when relaying — from the relay cache so
    // an author's images survive them going offline.
    const rec = (await getMedia(hash)) || (relayMode ? await getRelayMedia(hash) : null);
    if (!rec || !rec.blob) return; // we don't have it; stay silent
    const bytes = new Uint8Array(await rec.blob.arrayBuffer());
    sendMresp(bytes, peerId, { hash, mime: rec.mime, w: rec.w, h: rec.h });
  });

  recvMresp(async (data: Uint8Array, _peerId: string, meta: unknown) => {
    noteActivity();
    const m = (meta || {}) as { hash?: string; mime?: string; w?: number; h?: number };
    if (typeof m.hash !== "string") return;
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: m.mime || "image/jpeg" });
    // Integrity: the bytes must hash to the ref the post committed to.
    const got = await hashBlobBytes(blob);
    if (got !== m.hash) return; // reject mismatched / forged media
    const rec: MediaRec = { blob, mime: m.mime || "image/jpeg", w: m.w, h: m.h };
    await putMedia(m.hash, rec);
    if (relayMode) await putRelayMedia(m.hash, { ...rec, cachedAt: now().getTime() });
    const pend = pendingMedia.get(m.hash);
    if (pend) {
      pend.resolve?.(rec);
      // Do not delete here — requestMedia deletes after the race and fans out to waiters.
    }
  });

  const [sendSreq, recvSreq] = r.makeAction<{ reqId: string; q: string }>("sreq");
  const [sendSresp, recvSresp] = r.makeAction<{ reqId: string; events: ChirpEvent[] }>("sresp");

  // A peer is searching. Only a relay can answer (it holds the cross-author
  // aggregate); a non-relay stays silent. Results are signed events, so the
  // asker re-verifies — a relay can't forge or inject a match.
  recvSreq(async (payload: { reqId: string; q: string }, peerId: string) => {
    if (!relayMode) return;
    const { reqId, q } = payload || {};
    if (typeof q !== "string" || !q.trim()) return;
    const events = await searchRelay(q, { limit: 100 });
    if (events.length) sendSresp({ reqId, events }, peerId);
  });

  recvSresp(async (payload: { reqId: string; events: ChirpEvent[] }) => {
    noteActivity();
    const { reqId, events } = payload || {};
    const pend = pendingSearch.get(reqId);
    if (!pend) return;
    for (const ev of events || []) {
      if (!ev || pend.seenIds.has(ev.id)) continue;
      if (!(await verifyEvent(ev as unknown as Record<string, unknown>))) continue;
      if (blockSet.has(ev.author)) continue;
      pend.seenIds.add(ev.id);
      pend.collected.push(ev);
      await putSeen(ev); // cache discovered posts so they persist + render richly
      pend.onResult?.(ev);
    }
  });

  return {
    sendEvt,
    sendHello,
    sendFreq,
    sendFresp,
    sendPush,
    sendMreq,
    sendMresp,
    sendSreq,
    sendSresp,
  };
}

async function ingest(event: ChirpEvent | ProfileEvent) {
  if (!(await verifyEvent(event as unknown as Record<string, unknown>))) return;
  // Profile metadata rides the same evt channel but takes a separate path:
  // latest-wins per author, no feed/relay-event bookkeeping. A relay still
  // caches it (so it can re-serve an offline author's profile) and we fetch
  // the avatar bytes eagerly when relaying, mirroring post media.
  if ((event as ChirpEvent).kind === EVENT_KINDS.PROFILE) {
    const clean = {
      ...event,
      ...sanitizeProfile(event as unknown as Record<string, unknown>),
    } as unknown as ProfileEvent;
    const stored = await putProfile(clean);
    if (!stored) return;
    if (relayMode && clean.avatar && clean.avatar.hash)
      relayCacheMedia(clean.avatar.hash, clean.author);
    if (blockSet.has(clean.author)) return;
    noteActivity();
    handlers.onProfile?.(clean);
    return;
  }
  const ev = event as ChirpEvent;
  // Relay aggregate stores EVERY verified event — even from authors the
  // operator personally blocks (the relay is a public service; signatures
  // prevent forgery, and the operator's mute is a local-view concern, not
  // censorship of what the relay re-serves).
  if (relayMode) {
    const dropped = await putRelayEvent(ev);
    if (dropped) console.info(`[chirp relay] evicted ${dropped} oldest event(s) at cap`);
    if (ev.media && ev.media.hash) relayCacheMedia(ev.media.hash, ev.author);
  }
  if (blockSet.has(ev.author)) return; // refuse-their-pushes (and broadcasts)
  noteActivity();
  await putSeen(ev);
  handlers.onEvent?.(ev);
  onRelayChange?.();
}

// Background-fetch a media blob (post image/video/audio, or an avatar) so the
// relay can re-serve it later, even once the author is offline. requestMedia
// caches into the relay store too.
function relayCacheMedia(hash: string, author: string) {
  getRelayMedia(hash).then((have) => {
    if (!have) requestMedia(author, hash).catch(() => {});
  });
}

// When relaying, re-deliver any cached events that target `pubkey` (replies
// to / likes / reposts of their posts) which they may have missed offline.
async function reserveTargetedTo(pubkey: string, peerId: string) {
  try {
    const all = await getAllRelayEvents();
    const byId = new Map(all.map((e: ChirpEvent) => [e.id, e]));
    for (const ev of all) {
      if (ev.author === pubkey) continue; // they authored it; not a notification
      const targetId = ev.replyTo || ev.target;
      if (!targetId) continue;
      const parent = byId.get(targetId);
      if (parent && parent.author === pubkey) actions?.sendPush(ev, peerId);
    }
  } catch {}
}

function broadcastHello() {
  if (!actions) return;
  const c = current();
  actions.sendHello({
    pubkey: c?.signingPubkey,
    screenName: c?.screenName || "",
    serving: relayMode,
  });
}

export function isRelayMode() {
  return relayMode;
}

// Toggle relay mode. Persists, re-advertises presence so clients can discover
// the relay, and notifies the UI. `cb` (optional) is registered as the
// stats-change listener.
export async function setRelayMode(on: boolean, cb: (() => Promise<void> | void) | undefined) {
  if (cb !== undefined) onRelayChange = cb;
  relayMode = on === true;
  await setRelayEnabled(relayMode);
  broadcastHello();
  onRelayChange?.();
}

// Find a reachable relay (serving peer) in the roster, other than `exclude`.
export function findRelay(exclude: string): RosterRec | null {
  for (const r of roster.values()) {
    if (r.serving && r.pubkey !== exclude) return r;
  }
  return null;
}

// Backfill `author`'s timeline THROUGH a relay peer (used when the author
// themself is offline). Same fresp path as backfillFrom.
export async function backfillAuthorVia(relayPubkey: string, author: string, sinceTs: number) {
  if (!actions) return 0;
  const peerId = pubkeyToPeer.get(relayPubkey);
  if (!peerId) return 0;
  const reqId = Math.random().toString(36).slice(2, 10);
  const done = new Promise<number>((resolve) => pendingReq.set(reqId, { resolve, events: [] }));
  actions.sendFreq({ reqId, sinceTs: sinceTs || 0, author }, peerId);
  const result = await Promise.race([
    done,
    new Promise<number>((resolve) => setTimeout(() => resolve(0), 8000)),
  ]);
  pendingReq.delete(reqId);
  return result;
}

// Store locally, broadcast to the room, and best-effort push to specific
// target authors (so they get it even if not currently in the room).
async function publish(event: ChirpEvent, pushTo: string[] = []) {
  await putMyEvent(event);
  await putSeen(event);
  actions?.sendEvt(event);
  for (const pk of new Set(pushTo)) {
    if (pk && pk !== event.author) eventPush(pk, event);
  }
  handlers.onEvent?.(event); // loopback so it shows immediately
  return event;
}

export function eventPush(pubkey: string, event: ChirpEvent) {
  if (!actions) return;
  const peerId = pubkeyToPeer.get(pubkey);
  if (peerId) actions.sendPush(event, peerId);
}

export function resolveMention(handle: string) {
  const h = String(handle || "").toLowerCase();
  for (const r of roster.values()) {
    if ((r.screenName || "").toLowerCase() === h) return r.pubkey;
  }
  return null;
}

function mentionTargets(text: string) {
  const out: string[] = [];
  for (const h of parseMentions(text)) {
    const pk = resolveMention(h);
    if (pk) out.push(pk);
  }
  return out;
}

export async function post(
  text: string,
  media?: { hash: string; mime: string; w?: number; h?: number },
) {
  const c = requireIdentity();
  const fields: { kind: string; author: string; ts: number; text: string; media?: typeof media } = {
    kind: EVENT_KINDS.POST,
    author: c.signingPubkey,
    ts: now().getTime(),
    text,
  };
  if (media) fields.media = media;
  const event = (await makeEvent(
    fields as unknown as Parameters<typeof makeEvent>[0],
    c.signingPrivateKey,
  )) as unknown as ChirpEvent;
  return publish(event, mentionTargets(text));
}

// Publish (or update) my profile metadata: sign a "profile" event over the
// sanitized fields, persist it, broadcast it, and remember it so peers who
// join later also get it. `fields` is { name?, bio?, links?, avatar? }; the
// avatar bytes must already be in our media store (the caller stages them
// like a post image) so peers can fetch them by hash.
export async function publishProfile(fields: Record<string, unknown>) {
  const c = requireIdentity();
  const body = sanitizeProfile(fields);
  const event = (await makeEvent(
    { kind: EVENT_KINDS.PROFILE, author: c.signingPubkey, ts: now().getTime(), ...body },
    c.signingPrivateKey,
  )) as unknown as ProfileEvent;
  await putProfile(event);
  await putMyEvent(event as unknown as ChirpEvent); // so a follower backfilling my timeline also learns my profile
  myProfileEvent = event;
  actions?.sendEvt(event);
  handlers.onProfile?.(event); // loopback so my own UI updates immediately
  return event;
}

export async function reply(text: string, parentId: string, parentAuthor: string) {
  const c = requireIdentity();
  const event = (await makeEvent(
    {
      kind: EVENT_KINDS.POST,
      author: c.signingPubkey,
      ts: now().getTime(),
      text,
      replyTo: parentId,
    },
    c.signingPrivateKey,
  )) as unknown as ChirpEvent;
  return publish(event, [parentAuthor, ...mentionTargets(text)]);
}

export async function like(target: string, targetAuthor: string) {
  const c = requireIdentity();
  const event = (await makeEvent(
    { kind: EVENT_KINDS.LIKE, author: c.signingPubkey, ts: now().getTime(), target },
    c.signingPrivateKey,
  )) as unknown as ChirpEvent;
  return publish(event, [targetAuthor]);
}

export async function repost(target: string, targetAuthor: string, comment: string) {
  const c = requireIdentity();
  const fields: { kind: string; author: string; ts: number; target: string; comment?: string } = {
    kind: EVENT_KINDS.REPOST,
    author: c.signingPubkey,
    ts: now().getTime(),
    target,
  };
  if (comment) fields.comment = comment;
  const event = (await makeEvent(fields, c.signingPrivateKey)) as unknown as ChirpEvent;
  return publish(event, [targetAuthor]);
}

// Global search: fan a query out to every serving relay in the roster and
// merge their verified, deduped results. `onResult(event)` fires per hit as it
// arrives (the UI appends live); the returned promise resolves with the full
// collected list after a short window. Returns [] immediately if no relay is
// reachable — callers still show their own local seen-cache matches. Every hit
// is signature-checked in recvSresp, so a relay can't forge or poison results.
export async function search(
  query: string,
  {
    onResult,
    timeoutMs = 6000,
  }: { onResult?: (event: ChirpEvent) => void; timeoutMs?: number } = {},
): Promise<ChirpEvent[]> {
  const q = String(query || "").trim();
  if (!q || !actions) return [];
  const serving = [...roster.values()].filter((r) => r.serving);
  if (!serving.length) return [];
  const reqId = Math.random().toString(36).slice(2, 10);
  const entry: PendingSearch = { collected: [], seenIds: new Set(), onResult };
  pendingSearch.set(reqId, entry);
  for (const r of serving) {
    const peerId = pubkeyToPeer.get(r.pubkey);
    if (peerId) actions.sendSreq({ reqId, q }, peerId);
  }
  await new Promise((resolve) => setTimeout(resolve, timeoutMs));
  pendingSearch.delete(reqId);
  return entry.collected;
}

// Fetch an image's bytes from its author's host (or any peer that has it
// cached and answers). Resolves the cached record, or null on timeout.
export async function requestMedia(pubkey: string, hash: string): Promise<MediaRec | null> {
  const have = await getMedia(hash);
  if (have && have.blob) return have;
  if (!actions) return null;
  // Coalesce: if a fetch for this hash is already in flight, await the same result.
  const existing = pendingMedia.get(hash);
  if (existing) return new Promise((resolve) => existing.waiters.push(resolve));
  const peerId = pubkeyToPeer.get(pubkey);
  if (!peerId) return null;
  const entry: PendingMedia = { waiters: [] };
  pendingMedia.set(hash, entry);
  const done = new Promise<MediaRec | null>((resolve) => {
    entry.resolve = resolve;
  });
  actions.sendMreq({ hash }, peerId);
  const rec = await Promise.race([
    done,
    new Promise<MediaRec | null>((resolve) => setTimeout(() => resolve(null), 8000)),
  ]);
  pendingMedia.delete(hash);
  for (const w of entry.waiters) w(rec);
  return rec;
}

export async function backfillFrom(pubkey: string, sinceTs: number) {
  if (!actions) return 0;
  const peerId = pubkeyToPeer.get(pubkey);
  if (!peerId) return 0;
  const reqId = Math.random().toString(36).slice(2, 10);
  const done = new Promise<number>((resolve) => pendingReq.set(reqId, { resolve, events: [] }));
  actions.sendFreq({ reqId, sinceTs: sinceTs || 0 }, peerId);
  const result = await Promise.race([
    done,
    new Promise<number>((resolve) => setTimeout(() => resolve(0), 8000)),
  ]);
  pendingReq.delete(reqId);
  return result;
}
