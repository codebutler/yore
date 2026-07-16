// Pure derivation of "events that notify me" from a flat event list. No
// DOM / storage / network → bun-testable. A notification is any inbound
// event (not my own) that targets a post I authored — a reply, like, or
// repost — or a post that @mentions my screen name.

import { ChirpEvent } from "../apps/chirp/store.ts";
import { parseMentions } from "./protocol.ts";

export function notificationsFor(events: ChirpEvent[] | ({ id: string; kind: string; author: string; ts: number; text: string; } | { id: string; kind: string; author: string; ts: number; target: string; })[], myPubkey: string, myScreenName: string) {
  const myPostIds = new Set();
  for (const e of events) {
    if (e.author === myPubkey && e.kind === "post") myPostIds.add(e.id);
  }
  const handle = (myScreenName || "").toLowerCase();
  const out = [];
  for (const e of events) {
    if (e.author === myPubkey) continue; // never notify me of my own actions
    if (e.kind === "post" && e.replyTo && myPostIds.has(e.replyTo)) {
      out.push({ id: e.id, kind: "reply", event: e, targetId: e.replyTo });
    } else if (e.kind === "like" && myPostIds.has(e.target)) {
      out.push({ id: e.id, kind: "like", event: e, targetId: e.target });
    } else if (e.kind === "repost" && myPostIds.has(e.target)) {
      out.push({ id: e.id, kind: "repost", event: e, targetId: e.target });
    } else if (e.kind === "post" && handle && parseMentions(e.text || "").includes(handle)) {
      out.push({ id: e.id, kind: "mention", event: e, targetId: e.id });
    }
  }
  return out.sort((a, b) => b.event.ts - a.event.ts);
}

export function unreadCount(notifications: { id: any; kind: string; event: any; targetId: any; }[], lastReadTs: number) {
  let n = 0;
  for (const x of notifications) if (x.event.ts > lastReadTs) n++;
  return n;
}
