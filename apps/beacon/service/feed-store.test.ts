import { fixturePromise } from "../../../sdk/std/testing/promise.ts";
import { test, expect } from "bun:test";
import {
  parseFollowTarget,
  eventsForFeed,
  discoveredFeeds,
  unreadCountFor,
  totalUnread,
  lastTsForAuthor,
  maybeBackfill,
  refreshAll,
  searchEvents,
  isPeerFeedId,
} from "./feed-store.ts";

const ME = "a".repeat(64);
const ALICE = "b".repeat(64);
const BOB = "c".repeat(64);

function ev(id: string, author: string, ts: number, over = {}) {
  return { id, author, ts, title: id, body: "", ...over };
}

// ── parseFollowTarget ───────────────────────────────────────────────────

test("parseFollowTarget accepts a bare 64-hex pubkey, lowercased", () => {
  expect(parseFollowTarget(ALICE.toUpperCase())).toBe(ALICE);
});

test("parseFollowTarget extracts k= from a follow link", () => {
  expect(parseFollowTarget(`beacon:follow?k=${ALICE}`)).toBe(ALICE);
  expect(parseFollowTarget(`web:link?url=beacon%3Afollow%3Fk%3D${ALICE}`)).toBe(null); // encoded, not a literal ?k=
  expect(parseFollowTarget(`https://x/y?a=1&k=${ALICE}`)).toBe(ALICE);
});

test("parseFollowTarget rejects garbage / empty / short hex", () => {
  expect(parseFollowTarget(null)).toBe(null);
  expect(parseFollowTarget(undefined)).toBe(null);
  expect(parseFollowTarget("")).toBe(null);
  expect(parseFollowTarget("   ")).toBe(null);
  expect(parseFollowTarget("not-a-pubkey")).toBe(null);
  expect(parseFollowTarget("a".repeat(63))).toBe(null);
});

// ── eventsForFeed ───────────────────────────────────────────────────────

const events = [ev("1", ME, 100), ev("2", ALICE, 200), ev("3", BOB, 300), ev("4", ALICE, 50)];
const subSet = new Set([ALICE]);

test("eventsForFeed 'mine' returns only my posts", () => {
  expect(eventsForFeed(events, "mine", ME, subSet).map((e) => e.id)).toEqual(["1"]);
});

test("eventsForFeed 'all' returns mine + subscribed, newest first", () => {
  expect(eventsForFeed(events, "all", ME, subSet).map((e) => e.id)).toEqual(["2", "1", "4"]);
});

test("eventsForFeed 'public' returns everything regardless of subs", () => {
  expect(eventsForFeed(events, "public", ME, subSet).map((e) => e.id)).toEqual([
    "3",
    "2",
    "1",
    "4",
  ]);
});

test("eventsForFeed '<pubkey>' returns just that author's posts", () => {
  expect(eventsForFeed(events, BOB, ME, subSet).map((e) => e.id)).toEqual(["3"]);
});

test("eventsForFeed does not mutate the input array", () => {
  const copy = [...events];
  eventsForFeed(events, "public", ME, subSet);
  expect(events).toEqual(copy);
});

// ── discoveredFeeds ─────────────────────────────────────────────────────

const nameFor = (pk: string) => (pk === ALICE ? "Alice" : pk === BOB ? "Bob" : pk.slice(0, 8));

test("discoveredFeeds excludes self and lists every other seen author", () => {
  const d = discoveredFeeds(events, ME, [], nameFor);
  expect(d.map((f) => f.pubkey).sort()).toEqual([ALICE, BOB].sort());
});

test("discoveredFeeds marks roster-present authors online, others offline", () => {
  const d = discoveredFeeds(events, ME, [{ pubkey: ALICE }], nameFor);
  const alice = d.find((f) => f.pubkey === ALICE);
  const bob = d.find((f) => f.pubkey === BOB);
  expect(alice.online).toBe(true);
  expect(bob.online).toBe(false);
});

test("discoveredFeeds sorts online-first, then by name", () => {
  const d = discoveredFeeds(events, ME, [{ pubkey: BOB }], nameFor);
  expect(d.map((f) => f.pubkey)).toEqual([BOB, ALICE]);
});

test("discoveredFeeds includes a roster peer with no cached posts yet", () => {
  const stranger = "d".repeat(64);
  const d = discoveredFeeds(events, ME, [{ pubkey: stranger }], nameFor);
  expect(d.some((f) => f.pubkey === stranger && f.online)).toBe(true);
});

// ── unread counting ─────────────────────────────────────────────────────

test("unreadCountFor counts only unread posts in that feed", () => {
  const readIds = new Set(["2"]);
  expect(unreadCountFor(events, "all", ME, subSet, readIds)).toBe(2); // 1, 4 (2 is read)
});

test("totalUnread counts across mine + subscribed, ignoring public-only posts", () => {
  const readIds = new Set();
  // BOB (id "3") isn't subscribed and isn't me, so it's excluded.
  expect(totalUnread(events, ME, subSet, readIds)).toBe(3);
});

test("totalUnread respects the read watermark", () => {
  const readIds = new Set(["1", "2", "4"]);
  expect(totalUnread(events, ME, subSet, readIds)).toBe(0);
});

// ── lastTsForAuthor ─────────────────────────────────────────────────────

test("lastTsForAuthor returns the max ts for that author, 0 if none", () => {
  expect(lastTsForAuthor(events, ALICE)).toBe(200);
  expect(lastTsForAuthor(events, "e".repeat(64))).toBe(0);
});

// ── backfill orchestration ──────────────────────────────────────────────

test("maybeBackfill fetches once per subscribed roster peer, then skips it", async () => {
  const calls: [string, number][] = [];
  const backfillFrom = (pk: string, since: number) => {
    return fixturePromise(() => {
      calls.push([pk, since]);
      return 0;
    });
  };
  const backfilled = new Set();
  const roster = [{ pubkey: ALICE }, { pubkey: BOB }]; // BOB not subscribed
  await maybeBackfill(roster, subSet, events, backfilled, backfillFrom);
  expect(calls).toEqual([[ALICE, 200]]);
  expect(backfilled.has(ALICE)).toBe(true);

  // A second call with the same roster is a no-op (already backfilled).
  await maybeBackfill(roster, subSet, events, backfilled, backfillFrom);
  expect(calls.length).toBe(1);
});

test("refreshAll re-fetches every subscribed+online feed regardless of the backfilled cache", async () => {
  const calls: string[] = [];
  const backfillFrom = (pk: string) => {
    return fixturePromise(() => {
      calls.push(pk);
      return 5;
    });
  };
  const roster = [{ pubkey: ALICE }, { pubkey: BOB }];
  const total = await refreshAll(roster, subSet, events, backfillFrom);
  expect(calls).toEqual([ALICE]);
  expect(total).toBe(5);
});

// ---- RSS backend interplay -------------------------------------------

const FEED_URL = "blog/feed.xml";

test("isPeerFeedId: 64-hex yes, URLs no", () => {
  expect(isPeerFeedId(ME)).toBe(true);
  expect(isPeerFeedId(FEED_URL)).toBe(false);
  expect(isPeerFeedId("")).toBe(false);
});

test("eventsForFeed 'public' excludes RSS items; 'all' includes subscribed ones", () => {
  const events = [
    ev("p1", ALICE, 10),
    ev("r1", FEED_URL, 20, { format: "html", body: "<p>hi</p>" }),
  ];
  const subs = new Set([ALICE, FEED_URL]);
  expect(eventsForFeed(events, "public", ME, subs).map((e) => e.id)).toEqual(["p1"]);
  expect(eventsForFeed(events, "all", ME, subs).map((e) => e.id)).toEqual(["r1", "p1"]);
  expect(eventsForFeed(events, FEED_URL, ME, subs).map((e) => e.id)).toEqual(["r1"]);
});

test("discoveredFeeds skips RSS authors", () => {
  const events = [ev("p1", ALICE, 1), ev("r1", FEED_URL, 2, { format: "html" })];
  const found = discoveredFeeds(events, ME, [], (p) => p);
  expect(found.map((f) => f.pubkey)).toEqual([ALICE]);
});

test("searchEvents: AND terms across title + HTML-stripped body, case-insensitive", () => {
  const events = [
    ev("a", ALICE, 1, { title: "Wine cursors", body: "the I-beam never fired" }),
    ev("b", FEED_URL, 2, { title: "Toolkit", body: "<p>SplitView divider <em>hover</em></p>" }),
  ];
  expect(searchEvents(events, "wine beam").map((e) => e.id)).toEqual(["a"]);
  expect(searchEvents(events, "splitview HOVER").map((e) => e.id)).toEqual(["b"]);
  // Tag names don't match as text (the <em> markup is stripped).
  expect(searchEvents(events, "em").map((e) => e.id)).toEqual([]);
  expect(searchEvents(events, "").length).toBe(2);
  expect(searchEvents(events, "nomatch").length).toBe(0);
});

test("foreign follow targets and queries retain their established normalization", () => {
  const pubkey = "a".repeat(64);
  expect(parseFollowTarget({ toString: () => pubkey })).toBe(pubkey);
  expect(parseFollowTarget(null)).toBeNull();
  expect(searchEvents([], null)).toEqual([]);
  expect(searchEvents([], 42)).toEqual([]);
});
