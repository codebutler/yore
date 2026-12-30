// Between Nostr's events (NIP-01) and what the microblog keeps: notes,
// reposts, likes and profiles by name, where the wire counts kinds.

import type { NostrNote } from "../../../system/nostr.ts";
import type { JsonValue } from "../../../std/json-value.ts";
import { parseHashtags, sanitizeProfile } from "./text.ts";

/** A picture, video or sound a note carries. */
export interface BlogMedia {
  readonly hash: string;
  readonly mime: string;
  readonly w?: number;
  readonly h?: number;
  readonly url?: string;
}

/** One thing somebody did, as it is kept (the rows Chirp always stored). */
export interface BlogEvent {
  readonly id: string;
  readonly kind: "post" | "repost" | "like" | "reaction";
  readonly author: string;
  /** When, in real milliseconds (Nostr's clock, not the desktop's). */
  readonly ts: number;
  readonly text?: string;
  readonly replyTo?: string;
  readonly rootId?: string;
  readonly target?: string;
  readonly comment?: string;
  readonly content?: string;
  readonly media?: BlogMedia;
  readonly tags?: readonly (readonly string[])[];
}

/** An author's own description of themselves (kind 0), as it is kept. */
export interface BlogProfile {
  readonly author: string;
  readonly ts: number;
  readonly name?: string;
  readonly bio?: string;
  readonly links?: readonly string[];
  readonly avatar?: { readonly hash: string; readonly mime: string };
  readonly picture?: string;
  readonly nip05?: string;
  readonly raw?: JsonValue;
}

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

/** The tags without the notes a note only mentions (a quote's), which it does
 *  not answer. */
function answered(tags: readonly (readonly string[])[]): (readonly string[])[] {
  return tags.filter((t) => !(t[0] === "e" && t[3] === "mention"));
}

function replyToId(tags: readonly (readonly string[])[]): string | undefined {
  // NIP-10: prefer marked "reply", else last "e".
  const marked = tags.find((t) => t[0] === "e" && t[3] === "reply");
  if (marked?.[1]) return marked[1];
  return tagValues(answered(tags), "e").at(-1);
}

function rootId(tags: readonly (readonly string[])[]): string | undefined {
  const marked = tags.find((t) => t[0] === "e" && t[3] === "root");
  if (marked?.[1]) return marked[1];
  return tagValues(answered(tags), "e").at(0);
}

function imetaFromTags(tags: readonly (readonly string[])[]): BlogMedia | undefined {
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
  return {
    hash: hash || (url ?? ""),
    mime,
    ...(w !== undefined && h !== undefined ? { w, h } : {}),
    ...(url ? { url } : {}),
  };
}

/** A repost's content is a quote's comment, or (as other clients write a
 *  plain repost) the whole original event as JSON, which is not one. */
function repostComment(content: string): boolean {
  return content !== "" && !/^\s*\{[\s\S]*"sig"\s*:/.test(content);
}

/** A Nostr event as the microblog keeps it, or null for one it does not. */
export function noteToBlogEvent(note: NostrNote): BlogEvent | null {
  if (note.kind === NIP.TEXT) {
    const media = imetaFromTags(note.tags);
    const replyTo = replyToId(note.tags);
    const root = rootId(note.tags);
    return {
      id: note.id,
      kind: "post",
      author: note.pubkey,
      ts: note.createdAt * 1000,
      text: note.content,
      ...(replyTo ? { replyTo } : {}),
      ...(root ? { rootId: root } : {}),
      ...(media ? { media } : {}),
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
      ...(repostComment(note.content) ? { comment: note.content } : {}),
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

export function noteToProfile(note: NostrNote): BlogProfile | null {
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
    ...(picture ? { picture } : {}),
    ...(nip05 ? { nip05 } : {}),
    raw: raw as JsonValue,
  };
}

/** A text note: a reply names the thread's root and the note it answers
 *  (NIP-10), and everyone it is for (`mentions`) is tagged so it reaches them. */
export function buildTextNote(opts: {
  text: string;
  replyTo?: string;
  rootId?: string;
  media?: BlogMedia;
  mentions?: readonly string[];
}): { kind: number; content: string; tags: string[][] } {
  const tags: string[][] = [];
  if (opts.replyTo) {
    tags.push(["e", opts.rootId || opts.replyTo, "", "root"]);
    tags.push(["e", opts.replyTo, "", "reply"]);
  }
  for (const pk of new Set(opts.mentions)) tags.push(["p", pk]);
  for (const t of parseHashtags(opts.text)) tags.push(["t", t]);
  const media = opts.media;
  if (media) {
    const parts = ["imeta"];
    if (media.url) parts.push("url " + media.url);
    parts.push("m " + media.mime, "x " + media.hash);
    if (media.w && media.h) parts.push(`dim ${String(media.w)}x${String(media.h)}`);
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

export function buildDelete(ids: readonly string[]) {
  return {
    kind: NIP.DELETE,
    content: "",
    tags: ids.map((id) => ["e", id]),
  };
}

export function buildRelayList(urls: readonly string[]) {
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

/** The user's card (kind 0) over the one they had (`before`): what this
 *  desktop has no field for (a banner, a Lightning address) stays on it, and
 *  an empty field leaves it. */
export function buildMetadata(
  profile: {
    readonly name: string;
    readonly bio: string;
    readonly picture: string;
    readonly nip05: string;
    readonly website: string;
  },
  before?: JsonValue,
) {
  const content = new Map<string, JsonValue>(
    before && typeof before === "object" && !Array.isArray(before) ? Object.entries(before) : [],
  );
  const set = (key: string, value: string) => {
    if (value) content.set(key, value);
    else content.delete(key);
  };
  set("name", profile.name);
  // Other clients show this one first, so an old one would hide a new name.
  if (content.has("display_name")) set("display_name", profile.name);
  set("about", profile.bio);
  set("picture", profile.picture);
  set("nip05", profile.nip05);
  set("website", profile.website);
  return {
    kind: NIP.METADATA,
    content: JSON.stringify(Object.fromEntries(content)),
    tags: [] as string[][],
  };
}

export function contactsFromNote(note: NostrNote): string[] {
  if (note.kind !== NIP.CONTACTS) return [];
  return tagValues(note.tags, "p");
}

export function mutesFromNote(note: NostrNote): string[] {
  if (note.kind !== NIP.MUTE_LIST) return [];
  return tagValues(note.tags, "p");
}
