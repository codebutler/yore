// Pure derivation of "events that notify me" from a flat event list. No
// DOM / storage / network → bun-testable. A notification is any inbound
// event (not my own) that targets a post I authored — a reply, like, or
// repost — or a post that @mentions my screen name.

import { ChirpEvent } from "../../apps/chirp/store.ts";
import { parseMentions } from "./protocol.ts";

// A derived "something happened that concerns me" record — a reply, like,
// or repost targeting one of my posts, or a post that @mentions my handle.
export interface Notification {
  id: string;
  kind: string;
  event: ChirpEvent;
  targetId?: string;
}

export function notificationsFor(
  events: ChirpEvent[],
  myPubkey: string,
  myScreenName: string,
): Notification[] {
  const myPostIds = new Set<string>();
  for (const e of events) {
    if (e.author === myPubkey && e.kind === "post") myPostIds.add(e.id);
  }
  const handle = (myScreenName || "").toLowerCase();
  const out: Notification[] = [];
  for (const e of events) {
    if (e.author === myPubkey) continue; // never notify me of my own actions
    if (e.kind === "post" && e.replyTo && myPostIds.has(e.replyTo)) {
      out.push({ id: e.id, kind: "reply", event: e, targetId: e.replyTo });
    } else if (e.kind === "like" && e.target && myPostIds.has(e.target)) {
      out.push({ id: e.id, kind: "like", event: e, targetId: e.target });
    } else if (e.kind === "repost" && e.target && myPostIds.has(e.target)) {
      out.push({ id: e.id, kind: "repost", event: e, targetId: e.target });
    } else if (e.kind === "post" && handle && parseMentions(e.text || "").includes(handle)) {
      out.push({ id: e.id, kind: "mention", event: e, targetId: e.id });
    }
  }
  return out.sort((a, b) => b.event.ts - a.event.ts);
}

export function unreadCount(notifications: Notification[], lastReadTs: number): number {
  let n = 0;
  for (const x of notifications) if (x.event.ts > lastReadTs) n++;
  return n;
}
