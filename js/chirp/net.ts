// js/chirp/net.ts — Chirp networking via js/nostr/ (NDK or ?mocknostr=1).
// No Trystero. Maps NIP-01 ↔ ChirpEvent for the existing UI store.

import { loadOrCreate, current } from "../identity.ts";
import { ensureNostr, type NostrHandle, type NostrNote } from "../nostr/ensure.ts";
import { blossomUpload } from "../nostr/blossom.ts";
import { resolveMediaDisplayUrl } from "../nostr/media-url.ts";
import { now } from "../time.ts";
import {
  putSeen,
  putMyEvent,
  getMedia,
  putProfile,
  getLastReadTs,
  setLastReadTs,
} from "./store.ts";
import { getBlocks, getFollows, setFollows, TOPIC_BLOCKS_CHANGED } from "./lists.ts";
import { on as busOn } from "../bus.ts";
import {
  NIP,
  noteToChirpEvent,
  noteToProfile,
  buildTextNote,
  buildReaction,
  buildRepost,
  buildDelete,
  buildContacts,
  buildMuteList,
  buildMetadata,
  contactsFromNote,
} from "./nip.ts";
import { sanitizeProfile } from "./protocol.ts";
import type { ChirpEvent, ProfileEvent, RosterEntry } from "../apps/chirp/store.js";
import type { MediaRec } from "./store.ts";

export interface NetHooks {
  onEvent: (ev: ChirpEvent) => void;
  onProfile: (ev: ProfileEvent) => void;
  onRoster?: (r: RosterEntry[]) => void;
  onDm?: (ev: NostrNote) => void;
}

let handle: NostrHandle | null = null;
let unsubs: Array<() => void> = [];
let hooks: NetHooks | null = null;
let started = false;

async function ingestNote(note: NostrNote): Promise<void> {
  if (!hooks) return;
  const blocks = await getBlocks();
  const blockSet = new Set(blocks.map((b) => b.pubkey));
  if (blockSet.has(note.pubkey)) return;

  if (note.kind === NIP.METADATA) {
    const profile = noteToProfile(note);
    if (profile) {
      await putProfile(profile);
      hooks.onProfile(profile);
    }
    return;
  }
  if (note.kind === NIP.CONTACTS) {
    const me = current();
    if (me && note.pubkey === me.signingPubkey) {
      const pks = contactsFromNote(note);
      await setFollows(pks.map((pubkey) => ({ pubkey })));
    }
    return;
  }
  if (note.kind === NIP.DELETE) {
    // Local hide: mark deleted ids in meta via negative seen? Store handles
    // by letting the UI filter — we emit a synthetic like? Better: attach
    // deletedIds set on hooks via a dedicated path. For now drop silently
    // after caching the delete event id list on the event as kind "delete".
    const ids = note.tags.filter((t) => t[0] === "e").map((t) => t[1]);
    hooks.onEvent({
      id: note.id,
      kind: "delete",
      author: note.pubkey,
      ts: note.created_at * 1000,
      targets: ids,
    } as ChirpEvent);
    return;
  }

  const ev = noteToChirpEvent(note);
  if (!ev) return;
  await putSeen(ev);
  const me = current();
  if (me && ev.author === me.signingPubkey) await putMyEvent(ev);
  hooks.onEvent(ev);
}

export async function start(h: NetHooks): Promise<void> {
  if (started) return;
  started = true;
  hooks = h;
  await loadOrCreate();
  handle = await ensureNostr();
  const me = current()!;
  const follows = await getFollows();
  const followPks = follows.map((f) => f.pubkey).filter(Boolean);

  // Own timeline + metadata + contacts + notifications (#p)
  const baseFilters: import("../nostr/ensure.ts").NostrFilter[] = [
    {
      authors: [me.signingPubkey],
      kinds: [NIP.TEXT, NIP.REPOST, NIP.REACTION, NIP.METADATA, NIP.CONTACTS, NIP.DELETE],
      limit: 200,
    },
    { "#p": [me.signingPubkey], kinds: [NIP.TEXT, NIP.REPOST, NIP.REACTION], limit: 100 },
  ];
  if (followPks.length) {
    baseFilters.push({
      authors: followPks,
      kinds: [NIP.TEXT, NIP.REPOST, NIP.REACTION, NIP.METADATA],
      limit: 300,
    });
  }
  // Network sample — throttled public kind:1
  baseFilters.push({ kinds: [NIP.TEXT], limit: 40 });

  unsubs.push(handle.subscribe(baseFilters, (ev) => void ingestNote(ev)));

  // Seed roster from follows (Nostr has no live presence).
  hooks.onRoster?.(follows.map((f) => ({ pubkey: f.pubkey, screenName: f.screenName })));

  unsubs.push(
    busOn(TOPIC_BLOCKS_CHANGED, () => {
      /* filters re-checked on ingest */
    }),
  );
}

export function stop(): void {
  for (const u of unsubs) {
    try {
      u();
    } catch {
      /* */
    }
  }
  unsubs = [];
  hooks = null;
  started = false;
  handle = null;
}

export async function post(
  text: string,
  media?: { hash: string; mime: string; w?: number; h?: number },
): Promise<ChirpEvent> {
  await loadOrCreate();
  if (!handle) handle = await ensureNostr();
  let mediaUrl: string | undefined;
  let mediaHash = media?.hash;
  let mediaMime = media?.mime;
  let mediaW = media?.w;
  let mediaH = media?.h;
  if (media?.hash) {
    const local = await getMedia(media.hash);
    if (local) {
      const up = await blossomUpload(local.blob, { sourceApp: "chirp", mime: media.mime });
      mediaUrl = up.url;
      mediaHash = up.sha256;
    }
  }
  const partial = buildTextNote({
    text,
    mediaUrl,
    mediaHash,
    mediaMime,
    mediaW,
    mediaH,
  });
  const note = await handle.publish(partial);
  const ev = noteToChirpEvent(note)!;
  await putMyEvent(ev);
  await putSeen(ev);
  hooks?.onEvent(ev);
  return ev;
}

export async function reply(
  text: string,
  parentId: string,
  _parentAuthor: string,
): Promise<ChirpEvent> {
  await loadOrCreate();
  if (!handle) handle = await ensureNostr();
  // Look up root from known parent if we have it in seen — fall back to parentId.
  const partial = buildTextNote({ text, replyTo: parentId, rootId: parentId });
  const note = await handle.publish(partial);
  const ev = noteToChirpEvent(note)!;
  await putMyEvent(ev);
  await putSeen(ev);
  hooks?.onEvent(ev);
  return ev;
}

export async function like(targetId: string, targetAuthor: string): Promise<ChirpEvent> {
  if (!handle) handle = await ensureNostr();
  const note = await handle.publish(buildReaction(targetId, targetAuthor));
  const ev = noteToChirpEvent(note)!;
  await putMyEvent(ev);
  await putSeen(ev);
  hooks?.onEvent(ev);
  return ev;
}

export async function repost(
  targetId: string,
  targetAuthor: string,
  comment = "",
): Promise<ChirpEvent> {
  if (!handle) handle = await ensureNostr();
  const note = await handle.publish(buildRepost(targetId, targetAuthor, comment));
  const ev = noteToChirpEvent(note)!;
  await putMyEvent(ev);
  await putSeen(ev);
  hooks?.onEvent(ev);
  return ev;
}

/** Resolve @handle → pubkey from follows/roster (best-effort local). */
export function resolveMention(word: string): string | null {
  const w = String(word || "")
    .replace(/^@/, "")
    .toLowerCase();
  if (!w) return null;
  if (/^[0-9a-f]{64}$/i.test(w)) return w.toLowerCase();
  return null;
}

export async function search(
  query: string,
  opts: { onResult?: (event: ChirpEvent) => void; timeoutMs?: number } = {},
): Promise<ChirpEvent[]> {
  return searchNetwork(query, opts.onResult);
}

export async function deleteNote(ids: string[], reason = ""): Promise<void> {
  if (!handle) handle = await ensureNostr();
  await handle.publish(buildDelete(ids, reason));
}

export async function publishProfile(raw: {
  name?: string;
  bio?: string;
  picture?: string;
  nip05?: string;
  website?: string;
  avatarBlob?: Blob;
}): Promise<ProfileEvent> {
  if (!handle) handle = await ensureNostr();
  let picture = raw.picture;
  if (raw.avatarBlob) {
    const up = await blossomUpload(raw.avatarBlob, {
      sourceApp: "chirp",
      mime: raw.avatarBlob.type,
    });
    picture = up.url;
  }
  const sanitized = sanitizeProfile({
    name: raw.name,
    bio: raw.bio,
    links: raw.website ? [raw.website] : [],
  });
  const note = await handle.publish(
    buildMetadata({
      name: sanitized.name,
      bio: sanitized.bio,
      picture,
      nip05: raw.nip05,
      website: sanitized.links?.[0],
    }),
  );
  const profile = noteToProfile(note)!;
  await putProfile(profile);
  hooks?.onProfile(profile);
  return profile;
}

export async function publishFollows(pubkeys: string[]): Promise<void> {
  if (!handle) handle = await ensureNostr();
  await handle.publish(buildContacts(pubkeys));
  await setFollows(pubkeys.map((pubkey) => ({ pubkey })));
}

export async function publishMutes(pubkeys: string[]): Promise<void> {
  if (!handle) handle = await ensureNostr();
  await handle.publish(buildMuteList(pubkeys));
}

/** Resolve media for display — local IDB blob, else remote URL via COEP proxy. */
export async function requestMedia(
  _author: string,
  hashOrUrl: string,
): Promise<(MediaRec & { url?: string }) | null> {
  const local = await getMedia(hashOrUrl);
  if (local) return local;
  // hashOrUrl may be a full https URL (imeta) or a sha256 (look up blossom).
  let remote = hashOrUrl;
  if (/^[0-9a-f]{64}$/i.test(hashOrUrl)) {
    // Try default blossom path — callers usually pass url from imeta.
    return null;
  }
  try {
    const display = await resolveMediaDisplayUrl(remote);
    return { blob: new Blob(), mime: "application/octet-stream", url: display };
  } catch {
    return null;
  }
}

export async function mediaDisplayUrl(media: {
  hash?: string;
  url?: string;
  mime?: string;
}): Promise<string | null> {
  if (media.hash) {
    const local = await getMedia(media.hash);
    if (local) return URL.createObjectURL(local.blob);
  }
  const remote = (media as { url?: string }).url;
  if (remote && /^https?:\/\//i.test(remote)) {
    return resolveMediaDisplayUrl(remote);
  }
  if (media.hash && /^https?:\/\//i.test(media.hash)) {
    return resolveMediaDisplayUrl(media.hash);
  }
  return null;
}

// ── Compatibility shims (old mesh API) ──────────────────────────────────
// Backfill/relay helpers are no-ops on relays (subscriptions already cover
// follows). Kept so index.ts compiles until call sites are cleaned.

export async function backfillFrom(_pubkey: string, _sinceTs: number): Promise<number> {
  return 0;
}
export async function backfillAuthorVia(
  _relay: string,
  _author: string,
  _since: number,
): Promise<number> {
  return 0;
}
export function findRelay(_pubkey: string): null {
  return null;
}
export async function setRelayMode(_on: boolean, _cb?: () => void): Promise<void> {
  /* mesh relay removed */
}
export function isRelayMode(): boolean {
  return false;
}
export async function searchNetwork(
  q: string,
  onResult?: (e: ChirpEvent) => void,
): Promise<ChirpEvent[]> {
  if (!handle) handle = await ensureNostr();
  const notes = await handle.query([{ kinds: [NIP.TEXT], search: q, limit: 50 }]);
  const out: ChirpEvent[] = [];
  for (const n of notes) {
    const ev = noteToChirpEvent(n);
    if (ev) {
      out.push(ev);
      onResult?.(ev);
    }
  }
  return out;
}

export { getLastReadTs, setLastReadTs, now };
