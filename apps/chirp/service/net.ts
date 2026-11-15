import { promiseFrom } from "../../../sdk/std/promise.ts";
// apps/chirp/service/net.ts — Chirp networking over the system Nostr service (NDK or ?mocknostr=1).
// No Trystero. Maps NIP-01 ↔ ChirpEvent for the existing UI store.

import {
  publicIdentity as loadOrCreate,
  currentIdentity as current,
} from "../../../sdk/system/identity.ts";
import {
  blossomUpload as uploadMedia,
  publish,
  query,
  resolveMediaDisplayUrl,
  setUserRelays,
  subscribe,
  type NostrFilter,
  type NostrNote,
} from "../../../sdk/system/nostr.ts";
import { now } from "../../../sdk/std/time.ts";
import {
  putSeen,
  putMyEvent,
  getMedia,
  putProfile,
  getLastReadTs,
  setLastReadTs,
} from "./store.ts";
import { getBlocks, getFollows, setFollows, setBookmarks, TOPIC_BLOCKS_CHANGED } from "./lists.ts";
import { on as busOn } from "../../../sdk/system/bus.ts";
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
  buildBookmarkList,
  buildRelayList,
  contactsFromNote,
  bookmarksFromNote,
} from "./nip.ts";
import { sanitizeProfile } from "./protocol.ts";
import type { ChirpEvent, ProfileEvent, RosterEntry } from "../store.js";
import type { MediaRec } from "./store.ts";

/** A stored media blob's bytes, as the Nostr service uploads them. */
async function bytesOf(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

/** Cap on public Network sample events accepted per session start. */
const NETWORK_SAMPLE_CAP = 40;

export interface NetHooks {
  onEvent: (ev: ChirpEvent) => void;
  onProfile: (ev: ProfileEvent) => void;
  onRoster?: (r: RosterEntry[]) => void;
  onDm?: (ev: NostrNote) => void;
}

let unsubs: Array<() => void> = [];
let hooks: NetHooks | null = null;
let started = false;
// Invalidates async start/ingest work when Chirp stops (or starts again).
// A relay connection can outlive the window that requested it, so `started`
// alone cannot distinguish the continuation of an old start from the current
// lifecycle.
let lifecycle = 0;

async function ingestNote(note: NostrNote, run = lifecycle): Promise<void> {
  const runHooks = hooks;
  if (!runHooks || run !== lifecycle) return;
  const blocks = await getBlocks();
  if (run !== lifecycle) return;
  const blockSet = new Set(blocks.map((b) => b.pubkey));
  if (blockSet.has(note.pubkey)) return;

  if (note.kind === NIP.METADATA) {
    const profile = noteToProfile(note);
    if (profile) {
      await putProfile(profile);
      if (run !== lifecycle) return;
      runHooks.onProfile(profile);
    }
    return;
  }
  if (note.kind === NIP.CONTACTS) {
    const me = current();
    if (me && note.pubkey === me.pubkey) {
      const pks = contactsFromNote(note);
      await setFollows(pks.map((pubkey) => ({ pubkey })));
    }
    return;
  }
  if (note.kind === NIP.BOOKMARK_LIST) {
    const me = current();
    if (me && note.pubkey === me.pubkey) {
      await setBookmarks(bookmarksFromNote(note));
    }
    return;
  }
  if (note.kind === NIP.DELETE) {
    // Local hide: mark deleted ids in meta via negative seen? Store handles
    // by letting the UI filter — we emit a synthetic like? Better: attach
    // deletedIds set on hooks via a dedicated path. For now drop silently
    // after caching the delete event id list on the event as kind "delete".
    const ids = note.tags.filter((t) => t[0] === "e").map((t) => t[1]);
    runHooks.onEvent({
      id: note.id,
      kind: "delete",
      author: note.pubkey,
      ts: note.createdAt * 1000,
      targets: ids,
    } as ChirpEvent);
    return;
  }

  const ev = noteToChirpEvent(note);
  if (!ev) return;
  await putSeen(ev);
  if (run !== lifecycle) return;
  const me = current();
  if (me && ev.author === me.pubkey) await putMyEvent(ev);
  if (run !== lifecycle) return;
  runHooks.onEvent(ev);
}

export async function start(h: NetHooks): Promise<void> {
  if (started) return;
  started = true;
  hooks = h;
  const run = ++lifecycle;
  const me = await loadOrCreate();
  if (run !== lifecycle) return;
  const follows = await getFollows();
  if (run !== lifecycle) return;
  const followPks = follows.map((f) => f.pubkey).filter(Boolean);

  // Own timeline + metadata + contacts + notifications (#p)
  const baseFilters: NostrFilter[] = [
    {
      authors: [me.pubkey],
      kinds: [
        NIP.TEXT,
        NIP.REPOST,
        NIP.REACTION,
        NIP.METADATA,
        NIP.CONTACTS,
        NIP.DELETE,
        NIP.BOOKMARK_LIST,
        NIP.MUTE_LIST,
        NIP.RELAY_LIST,
      ],
      limit: 200,
    },
    { taggedPubkeys: [me.pubkey], kinds: [NIP.TEXT, NIP.REPOST, NIP.REACTION], limit: 100 },
  ];
  if (followPks.length) {
    baseFilters.push({
      authors: followPks,
      kinds: [NIP.TEXT, NIP.REPOST, NIP.REACTION, NIP.METADATA],
      limit: 300,
    });
  }
  const own = await subscribe(baseFilters, (ev) => void ingestNote(ev, run));
  if (run !== lifecycle) {
    own.cancel();
    return;
  }
  unsubs.push(() => {
    own.cancel();
  });

  // Network sample — separate throttled public kind:1 subscription.
  let networkLeft = NETWORK_SAMPLE_CAP;
  const followSet = new Set(followPks);
  const sample = await subscribe([{ kinds: [NIP.TEXT], limit: NETWORK_SAMPLE_CAP }], (ev) => {
    if (followSet.has(ev.pubkey) || ev.pubkey === me.pubkey) {
      void ingestNote(ev, run);
      return;
    }
    if (networkLeft <= 0) return;
    networkLeft -= 1;
    void ingestNote(ev, run);
  });
  if (run !== lifecycle) {
    sample.cancel();
    return;
  }
  unsubs.push(() => {
    sample.cancel();
  });

  // Seed roster from follows (Nostr has no live presence).
  h.onRoster?.(follows.map((f) => ({ pubkey: f.pubkey, screenName: f.screenName })));

  unsubs.push(
    busOn(TOPIC_BLOCKS_CHANGED, () => {
      /* filters re-checked on ingest */
    }),
  );
}

export function stop(): void {
  lifecycle += 1;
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
}

export async function post(
  text: string,
  media?: { hash: string; mime: string; w?: number; h?: number },
): Promise<ChirpEvent> {
  await loadOrCreate();
  let mediaUrl: string | undefined;
  let mediaHash = media?.hash;
  let mediaMime = media?.mime;
  let mediaW = media?.w;
  let mediaH = media?.h;
  if (media?.hash) {
    const local = await getMedia(media.hash);
    if (local) {
      const up = await uploadMedia(await bytesOf(local.blob), {
        sourceApp: "chirp",
        mime: media.mime,
      });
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
  const note = await publish(partial);
  const ev = noteToChirpEvent(note);
  if (!ev) throw new Error("Published note cannot be represented as a Chirp event");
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
  // Look up root from known parent if we have it in seen — fall back to parentId.
  const partial = buildTextNote({ text, replyTo: parentId, rootId: parentId });
  const note = await publish(partial);
  const ev = noteToChirpEvent(note);
  if (!ev) throw new Error("Published note cannot be represented as a Chirp event");
  await putMyEvent(ev);
  await putSeen(ev);
  hooks?.onEvent(ev);
  return ev;
}

export async function like(targetId: string, targetAuthor: string): Promise<ChirpEvent> {
  return react(targetId, targetAuthor, "+");
}

/** NIP-25 reaction — content is "+" (like) or an emoji. */
export async function react(
  targetId: string,
  targetAuthor: string,
  content = "+",
): Promise<ChirpEvent> {
  const note = await publish(buildReaction(targetId, targetAuthor, content));
  const ev = noteToChirpEvent(note);
  if (!ev) throw new Error("Published note cannot be represented as a Chirp event");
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
  const note = await publish(buildRepost(targetId, targetAuthor, comment));
  const ev = noteToChirpEvent(note);
  if (!ev) throw new Error("Published note cannot be represented as a Chirp event");
  await putMyEvent(ev);
  await putSeen(ev);
  hooks?.onEvent(ev);
  return ev;
}

/** Resolve @handle → pubkey from follows/roster (best-effort local). */
export function resolveMention(word: string): string | null {
  const w = (word || "").replace(/^@/, "").toLowerCase();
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
  await publish(buildDelete(ids, reason));
}

export async function publishProfile(raw: {
  name?: string;
  bio?: string;
  picture?: string;
  nip05?: string;
  website?: string;
  links?: string[];
  avatarBlob?: Blob;
  avatar?: { hash: string; mime?: string };
}): Promise<ProfileEvent> {
  let picture = raw.picture;
  if (raw.avatarBlob) {
    const up = await uploadMedia(await bytesOf(raw.avatarBlob), {
      sourceApp: "chirp",
      mime: raw.avatarBlob.type,
    });
    picture = up.url;
  } else if (raw.avatar?.hash) {
    const local = await getMedia(raw.avatar.hash);
    if (local?.blob) {
      const up = await uploadMedia(await bytesOf(local.blob), {
        sourceApp: "chirp",
        mime: raw.avatar.mime || local.mime,
      });
      picture = up.url;
    }
  }
  const website = raw.website || (raw.links && raw.links[0]) || undefined;
  const sanitized = sanitizeProfile({
    name: raw.name,
    bio: raw.bio,
    links: raw.links || (website ? [website] : []),
  });
  const note = await publish(
    buildMetadata({
      name: sanitized.name,
      bio: sanitized.bio,
      picture,
      nip05: raw.nip05,
      website: sanitized.links?.[0],
    }),
  );
  const profile = noteToProfile(note);
  if (!profile) throw new Error("Published metadata cannot be represented as a Chirp profile");
  await putProfile(profile);
  hooks?.onProfile(profile);
  return profile;
}

export async function publishFollows(pubkeys: string[]): Promise<void> {
  await publish(buildContacts(pubkeys));
  await setFollows(pubkeys.map((pubkey) => ({ pubkey })));
}

export async function publishMutes(pubkeys: string[]): Promise<void> {
  await publish(buildMuteList(pubkeys));
}

export async function publishBookmarks(eventIds: string[]): Promise<void> {
  await publish(buildBookmarkList(eventIds));
}

/** Publish NIP-65 kind 10002 and persist local bootstrap override. */
export async function publishRelayList(urls: string[]): Promise<void> {
  await setUserRelays(urls);
  await publish(buildRelayList(urls));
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

export function backfillFrom(_pubkey: string, _sinceTs: number): Promise<number> {
  return promiseFrom(() => {
    return 0;
  });
}
export function backfillAuthorVia(
  _relay: string,
  _author: string,
  _since: number,
): Promise<number> {
  return promiseFrom(() => {
    return 0;
  });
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
  try {
    const notes = await query([{ kinds: [NIP.TEXT], search: q, limit: 50 }]);
    const out: ChirpEvent[] = [];
    for (const n of notes) {
      const ev = noteToChirpEvent(n);
      if (ev) {
        out.push(ev);
        onResult?.(ev);
      }
    }
    return out;
  } catch (e) {
    // NIP-50 unsupported / relay error — degrade silently; UI already shows local hits.
    console.warn("[chirp] network search degraded:", e);
    return [];
  }
}

export { getLastReadTs, setLastReadTs, now };
