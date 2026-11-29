// apps/chirp/service/nip.ts — map between NIP-01 events and Chirp's UI event shape.
// Keeps view/store on string kinds ("post"/"like"/…) while the wire is numeric.

import type { NostrNote } from "../../../sdk/system/nostr.ts";
import type { ChirpEvent, ProfileEvent } from "../store.ts";
import { parseHashtags, parseMentions, sanitizeProfile } from "./protocol.ts";

export const NIP = {
  METADATA: 0,
  TEXT: 1,
  CONTACTS: 3,
  DELETE: 5,
  REPOST: 6,
  REACTION: 7,
  MUTE_LIST: 10000,
  RELAY_LIST: 10002,
  BOOKMARK_LIST: 10003,
  BLOSSOM_LIST: 10063,
} as const;

function tagValues(tags: readonly (readonly string[])[], name: string): string[] {
  return tags
    .filter((t) => t[0] === name)
    .map((t) => t[1])
    .filter((value): value is string => value !== undefined && value.length > 0);
}

function replyToId(tags: readonly (readonly string[])[]): string | undefined {
  // NIP-10: prefer marked "reply", else last "e".
  const marked = tags.find((t) => t[0] === "e" && t[3] === "reply");
  if (marked?.[1]) return marked[1];
  const es = tagValues(tags, "e");
  return es.at(-1);
}

function rootId(tags: readonly (readonly string[])[]): string | undefined {
  const marked = tags.find((t) => t[0] === "e" && t[3] === "root");
  if (marked?.[1]) return marked[1];
  const es = tagValues(tags, "e");
  return es.at(0);
}

function imetaFromTags(tags: readonly (readonly string[])[]): ChirpEvent["media"] | undefined {
  // imeta tag: ["imeta", "url https://…", "m image/jpeg", "x <sha256>", "dim WxH"]
  const imeta = tags.find((t) => t[0] === "imeta");
  if (!imeta) return undefined;
  const map: Record<string, string> = {};
  for (let i = 1; i < imeta.length; i++) {
    const value = imeta[i];
    if (!value) continue;
    const [key, ...rest] = value.split(/\s+/);
    if (key && rest.length > 0) map[key] = rest.join(" ");
  }
  const url = map.url;
  const mime = map.m || "application/octet-stream";
  const hash = map.x || "";
  let w: number | undefined;
  let h: number | undefined;
  if (map.dim) {
    const m = /^(\d+)x(\d+)$/.exec(map.dim);
    if (m) {
      w = Number(m[1]);
      h = Number(m[2]);
    }
  }
  if (!url && !hash) return undefined;
  return { hash: hash || url, mime, w, h, url } as ChirpEvent["media"] & { url?: string };
}

/** Convert a NIP-01 note into Chirp's UI event (or null if irrelevant). */
export function noteToChirpEvent(note: NostrNote): ChirpEvent | null {
  if (note.kind === NIP.TEXT) {
    const media = imetaFromTags(note.tags);
    const replyTo = replyToId(note.tags);
    return {
      id: note.id,
      kind: "post",
      author: note.pubkey,
      ts: note.createdAt * 1000,
      text: note.content,
      replyTo,
      rootId: rootId(note.tags),
      media,
      tags: note.tags,
    };
  }
  if (note.kind === NIP.REPOST) {
    const target = tagValues(note.tags, "e")[0];
    if (!target) return null;
    return {
      id: note.id,
      kind: "repost",
      author: note.pubkey,
      ts: note.createdAt * 1000,
      target,
      comment: note.content || undefined,
      tags: note.tags,
    };
  }
  if (note.kind === NIP.REACTION) {
    const target = tagValues(note.tags, "e")[0];
    if (!target) return null;
    const c = note.content || "+";
    // "+" / empty / heart → like counter; other emoji → reaction events.
    if (c === "+" || c === "" || c === "❤" || c === "❤️") {
      return {
        id: note.id,
        kind: "like",
        author: note.pubkey,
        ts: note.createdAt * 1000,
        target,
        content: c || "+",
        tags: note.tags,
      };
    }
    return {
      id: note.id,
      kind: "reaction",
      author: note.pubkey,
      ts: note.createdAt * 1000,
      target,
      content: c,
      tags: note.tags,
    };
  }
  return null;
}

export function noteToProfile(note: NostrNote): ProfileEvent | null {
  if (note.kind !== NIP.METADATA) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(note.content || "{}");
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const metadata: {
    name?: unknown;
    display_name?: unknown;
    about?: unknown;
    website?: unknown;
    picture?: unknown;
    nip05?: unknown;
  } = raw;
  const sanitized = sanitizeProfile({
    name: typeof metadata.name === "string" ? metadata.name : metadata.display_name,
    bio: typeof metadata.about === "string" ? metadata.about : "",
    links: typeof metadata.website === "string" ? [metadata.website] : [],
  });
  const picture = typeof metadata.picture === "string" ? metadata.picture : undefined;
  const nip05 = typeof metadata.nip05 === "string" ? metadata.nip05 : undefined;
  return {
    author: note.pubkey,
    ts: note.createdAt * 1000,
    ...sanitized,
    picture,
    nip05,
    raw,
  };
}

export function buildTextNote(opts: {
  text: string;
  replyTo?: string;
  rootId?: string;
  mediaUrl?: string;
  mediaHash?: string;
  mediaMime?: string;
  mediaW?: number;
  mediaH?: number;
  mentionPubkeys?: string[];
}): { kind: number; content: string; tags: string[][] } {
  const tags: string[][] = [];
  if (opts.replyTo) {
    const root = opts.rootId || opts.replyTo;
    tags.push(["e", root, "", "root"]);
    tags.push(["e", opts.replyTo, "", "reply"]);
  }
  for (const pk of opts.mentionPubkeys ||
    parseMentions(opts.text)
      .map(() => "")
      .filter(Boolean)) {
    // Mentions in text are @handles locally; when we have resolved pubkeys, tag them.
    void pk;
  }
  for (const pk of opts.mentionPubkeys || []) {
    tags.push(["p", pk]);
  }
  for (const t of parseHashtags(opts.text)) {
    tags.push(["t", t]);
  }
  if (opts.mediaUrl || opts.mediaHash) {
    const parts = ["imeta"];
    if (opts.mediaUrl) parts.push("url " + opts.mediaUrl);
    if (opts.mediaMime) parts.push("m " + opts.mediaMime);
    if (opts.mediaHash) parts.push("x " + opts.mediaHash);
    if (opts.mediaW && opts.mediaH) parts.push(`dim ${String(opts.mediaW)}x${String(opts.mediaH)}`);
    tags.push(parts);
  }
  return { kind: NIP.TEXT, content: opts.text, tags };
}

export function buildReaction(targetId: string, targetAuthor: string, content = "+") {
  return {
    kind: NIP.REACTION,
    content,
    tags: [
      ["e", targetId],
      ["p", targetAuthor],
    ],
  };
}

export function buildRepost(targetId: string, targetAuthor: string, comment = "") {
  return {
    kind: NIP.REPOST,
    content: comment,
    tags: [
      ["e", targetId],
      ["p", targetAuthor],
    ],
  };
}

export function buildDelete(ids: string[], reason = "") {
  return {
    kind: NIP.DELETE,
    content: reason,
    tags: ids.map((id) => ["e", id]),
  };
}

export function buildContacts(pubkeys: string[]) {
  return {
    kind: NIP.CONTACTS,
    content: "",
    tags: pubkeys.map((pk) => ["p", pk]),
  };
}

export function buildMuteList(pubkeys: string[]) {
  return {
    kind: NIP.MUTE_LIST,
    content: "",
    tags: pubkeys.map((pk) => ["p", pk]),
  };
}

export function buildBookmarkList(eventIds: string[]) {
  return {
    kind: NIP.BOOKMARK_LIST,
    content: "",
    tags: eventIds.map((id) => ["e", id]),
  };
}

export function buildRelayList(urls: string[]) {
  // NIP-65: ["r", url, "read"|"write"|""]
  return {
    kind: NIP.RELAY_LIST,
    content: "",
    tags: urls.map((u) => ["r", u]),
  };
}

export function bookmarksFromNote(note: NostrNote): string[] {
  if (note.kind !== NIP.BOOKMARK_LIST) return [];
  return tagValues(note.tags, "e");
}

export function buildMetadata(profile: {
  name?: string;
  bio?: string;
  picture?: string;
  nip05?: string;
  website?: string;
}) {
  const content: Record<string, string> = {};
  if (profile.name) content.name = profile.name;
  if (profile.bio) content.about = profile.bio;
  if (profile.picture) content.picture = profile.picture;
  if (profile.nip05) content.nip05 = profile.nip05;
  if (profile.website) content.website = profile.website;
  return { kind: NIP.METADATA, content: JSON.stringify(content), tags: [] as string[][] };
}

export function contactsFromNote(note: NostrNote): string[] {
  if (note.kind !== NIP.CONTACTS) return [];
  return tagValues(note.tags, "p");
}
