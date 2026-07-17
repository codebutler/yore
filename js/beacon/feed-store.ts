// js/beacon/feed-store.js
// Beacon's feed data model — DOM-free filtering/counting/discovery over the
// reader's known-events cache, plus the backfill orchestration that keeps a
// followed feed's timeline caught up. Extracted out of js/apps/beacon/view.ts
// (issue #438 W3 "views are UI-only" cleanup): view.ts still owns the mutable
// `knownEvents` Map/`backfilled` Set (they're wired tightly to the network
// callbacks + dataTick bump), but every question asked of that cache — "what
// shows in feed X", "who's discoverable", "how many are unread", "who needs
// backfilling" — is pure/injectable here, so it's bun-testable headless (no
// IndexedDB/DOM/network at import time).
//
// Every function takes its event list as a plain iterable (view.ts passes
// `knownEvents.values()`) rather than reaching into a store of its own — this
// module has no persistent state and no import-time side effects.

// A feed pubkey/link pasted into "Follow a feed…" or carried by a
// beacon:follow?k=/beacon:post?k= URL. Returns the lowercased 64-hex pubkey,
// or null if `raw` doesn't look like one.
export function parseFollowTarget(raw: string) {
  const s = String(raw || "").trim();
  if (!s) return null;
  // Bare 64-hex pubkey.
  if (/^[0-9a-fA-F]{64}$/.test(s)) return s.toLowerCase();
  // beacon:follow?k=<hex> (optionally wrapped as a web #link=).
  const m = /[?&]k=([0-9a-fA-F]{64})/.exec(s);
  if (m) return m[1].toLowerCase();
  return null;
}

export type BeaconEvent = { id: string; author: string; ts: number; title?: string; body: string };
type RosterEntry = { pubkey: string };

// Filter+sort a feed's timeline (newest first). `feed` is one of
// 'all' | 'mine' | 'public' | '<author pubkey>'.
export function eventsForFeed(
  events: Iterable<BeaconEvent>,
  feed: string,
  myPubkey: string,
  subSet: Set<string>,
) {
  let list = [...events];
  if (feed === "mine") {
    list = list.filter((e) => e.author === myPubkey);
  } else if (feed === "all") {
    list = list.filter((e) => e.author === myPubkey || subSet.has(e.author));
  } else if (feed === "public") {
    // Firehose: every post seen on the network, regardless of who you follow.
  } else {
    list = list.filter((e) => e.author === feed);
  }
  return list.sort((a, b) => b.ts - a.ts);
}

// Distinct authors we've ever seen on the network (from cached posts + live
// presence), excluding ourselves — the auto-built feed directory. Online
// feeds float to the top. `nameFor(pubkey)` resolves a display name for the
// tie-break sort — view-owned (roster screen name > sub title > short
// pubkey), so it's injected rather than duplicated here.
export function discoveredFeeds(
  events: Iterable<BeaconEvent>,
  myPubkey: string,
  roster: Iterable<RosterEntry>,
  nameFor: (pubkey: string) => string,
) {
  const seen = new Map();
  for (const e of events) {
    if (e.author === myPubkey) continue;
    if (!seen.has(e.author)) seen.set(e.author, { pubkey: e.author, online: false });
  }
  for (const r of roster) {
    if (r.pubkey === myPubkey) continue;
    const rec = seen.get(r.pubkey) || { pubkey: r.pubkey, online: false };
    rec.online = true;
    seen.set(r.pubkey, rec);
  }
  return [...seen.values()].sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1; // online first
    return nameFor(a.pubkey).localeCompare(nameFor(b.pubkey));
  });
}

export function unreadCountFor(
  events: Iterable<BeaconEvent>,
  feed: string,
  myPubkey: string,
  subSet: Set<string>,
  readIds: Set<string>,
) {
  return eventsForFeed(events, feed, myPubkey, subSet).filter((e) => !readIds.has(e.id)).length;
}

export function totalUnread(
  events: Iterable<BeaconEvent>,
  myPubkey: string,
  subSet: Set<string>,
  readIds: Set<string>,
) {
  let n = 0;
  for (const e of events) {
    if (readIds.has(e.id)) continue;
    if (e.author === myPubkey || subSet.has(e.author)) n++;
  }
  return n;
}

export function lastTsForAuthor(events: Iterable<BeaconEvent>, pubkey: string) {
  let max = 0;
  for (const e of events) if (e.author === pubkey && e.ts > max) max = e.ts;
  return max;
}

// Backfill every subscribed-and-online author we haven't already backfilled
// this session. `backfilled` is a Set the caller owns and this mutates in
// place (mirrors the view's original module-local Set — a peer is only
// caught up once per connection, not on every roster tick). `backfillFrom`
// is the network call (js/beacon/net.js `backfillFrom`), injected so this
// stays testable without a live Trystero room.
export async function maybeBackfill(
  roster: RosterEntry[],
  subSet: Set<string>,
  events: Iterable<BeaconEvent>,
  backfilled: Set<string>,
  backfillFrom: (pubkey: string, sinceTs: number) => Promise<unknown>,
) {
  for (const r of roster) {
    if (!subSet.has(r.pubkey)) continue;
    if (backfilled.has(r.pubkey)) continue;
    backfilled.add(r.pubkey);
    await backfillFrom(r.pubkey, lastTsForAuthor(events, r.pubkey));
  }
}

// Re-backfill every subscribed feed currently online, ignoring the
// `backfilled` session cache — the toolbar's manual "catch up" refresh.
// Returns the total number of events fetched.
export async function refreshAll(
  roster: RosterEntry[],
  subSet: Set<string>,
  events: Iterable<BeaconEvent>,
  backfillFrom: (pubkey: string, sinceTs: number) => Promise<unknown>,
) {
  let total = 0;
  for (const r of roster) {
    if (!subSet.has(r.pubkey)) continue;
    total += Number(await backfillFrom(r.pubkey, lastTsForAuthor(events, r.pubkey))) || 0;
  }
  return total;
}
