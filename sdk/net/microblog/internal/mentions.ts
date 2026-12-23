// What in a list of events is about the user: a reply to, or a like or
// repost of, a note of theirs, or a note that names them. Pure.

import type { BlogEvent } from "./events.ts";
import { parseMentions } from "./text.ts";

/** One thing about the user. */
export interface BlogMention {
  readonly id: string;
  readonly kind: "reply" | "like" | "repost" | "mention";
  readonly event: BlogEvent;
  /** The note it is about: the user's own, or the one naming them. */
  readonly noteId: string;
}

/** What in `events` is about the user, newest first. */
export function mentionsOf(
  events: Iterable<BlogEvent>,
  me: { readonly pubkey: string; readonly name: string },
): BlogMention[] {
  const all = [...events];
  const mine = new Set(
    all.filter((e) => e.author === me.pubkey && e.kind === "post").map((e) => e.id),
  );
  const handle = me.name.toLowerCase();
  const names = (e: BlogEvent) =>
    (handle !== "" && parseMentions(e.text).includes(handle)) ||
    // A reply tags everyone in its thread, which is not naming them.
    (!e.replyTo && e.tags?.some((t) => t[0] === "p" && t[1] === me.pubkey) === true);
  const out: BlogMention[] = [];
  for (const e of all) {
    if (e.author === me.pubkey) continue;
    if (e.kind === "post") {
      if (e.replyTo && mine.has(e.replyTo))
        out.push({ id: e.id, kind: "reply", event: e, noteId: e.replyTo });
      else if (names(e)) out.push({ id: e.id, kind: "mention", event: e, noteId: e.id });
    } else if (e.target && mine.has(e.target)) {
      const kind = e.kind === "repost" ? "repost" : "like";
      out.push({ id: e.id, kind, event: e, noteId: e.target });
    }
  }
  return out.sort((a, b) => b.event.ts - a.event.ts);
}
