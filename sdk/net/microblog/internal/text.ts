// What the microblog reads out of a note's text: @names, #tags, whether it
// answers a search, and a profile's fields held to their limits. Pure.

import type { BlogEvent } from "./events.ts";

/** How long a profile's fields may be, and how many links it may have. */
export const PROFILE_LIMITS = { name: 40, bio: 200, link: 200, links: 4 };

// A mention/hashtag token: the sigil, then 1–32 word chars, not preceded
// by a word char (so emails like a@b don't match). Returns lowercased
// unique values in first-seen order.
function parseTokens(text: unknown, sigil: string) {
  if (typeof text !== "string") return [];
  const re = new RegExp(`(^|[^\\w])\\${sigil}([A-Za-z0-9_]{1,32})`, "g");
  const out = [];
  const seen = new Set();
  let m;
  while ((m = re.exec(text)) !== null) {
    const tok = m[2];
    if (!tok) continue;
    const normalized = tok.toLowerCase();
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

export function parseMentions(text: unknown) {
  return parseTokens(text, "@");
}

export function parseHashtags(text: unknown) {
  return parseTokens(text, "#");
}

// True iff `event` is a top-level post that matches the search `query`. A query
// beginning with `#` matches the post's hashtags exactly (so `#go` does NOT
// match `#golang`); any other query is a case-insensitive substring match
// against the post text. Replies and non-post kinds never match (search is for
// discovering posts, not threads). Pure → bun-testable, reused by the relay
// store query and the in-app local search.
export function matchesQuery(event: BlogEvent, query: string): boolean {
  if (event.kind !== "post" || event.replyTo) return false;
  const q = query.trim().toLowerCase();
  if (!q) return false;
  if (q.startsWith("#")) return q.length > 1 && parseHashtags(event.text).includes(q.slice(1));
  return (event.text ?? "").toLowerCase().includes(q);
}

// Clamp a raw profile object to the signed-and-stored shape. Pure: same input
// → same output, no DOM/network. Drops empties so an absent field isn't an
// empty string in the canonical JSON. `links` keeps only http(s) URLs (the
// only schemes we'll render as clickable), trimmed, deduped, capped. `avatar`
// is passed through only when it's a well-formed media ref ({ hash, mime }).
export interface SanitizedProfile {
  name?: string;
  bio?: string;
  links?: string[];
  avatar?: { hash: string; mime: string; w?: number; h?: number };
}

export function sanitizeProfile(raw: string | object): SanitizedProfile {
  const out: SanitizedProfile = {};
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Record<string, unknown>;
  const name = typeof r.name === "string" ? r.name.trim().slice(0, PROFILE_LIMITS.name) : "";
  if (name) out.name = name;
  const bio = typeof r.bio === "string" ? r.bio.trim().slice(0, PROFILE_LIMITS.bio) : "";
  if (bio) out.bio = bio;
  if (Array.isArray(r.links)) {
    const seen = new Set();
    const links: string[] = [];
    for (const l of r.links) {
      if (typeof l !== "string") continue;
      const url = l.trim().slice(0, PROFILE_LIMITS.link);
      if (!/^https?:\/\/\S+$/i.test(url)) continue;
      const key = url.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      links.push(url);
      if (links.length >= PROFILE_LIMITS.links) break;
    }
    if (links.length) out.links = links;
  }
  const a = r.avatar as Record<string, unknown> | undefined;
  if (
    a &&
    typeof a === "object" &&
    typeof a.hash === "string" &&
    /^[0-9a-f]{64}$/.test(a.hash) &&
    typeof a.mime === "string"
  ) {
    out.avatar = { hash: a.hash, mime: a.mime };
    if (typeof a.w === "number") out.avatar.w = a.w;
    if (typeof a.h === "number") out.avatar.h = a.h;
  }
  return out;
}
