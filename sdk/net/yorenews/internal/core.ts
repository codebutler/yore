// The YoreNews reader core: the posts a desktop knows (its own, the feeds it
// follows and what passes on the network), its read marks, the feeds it
// follows, and the `yore-beacon` YoreNet room. Everything the outside world
// does (storage, signing, the room, fetching feeds, the clock) comes in as
// `NewsDeps`, so the same core runs the desktop (yorenews.ts builds the real
// deps) and a Wren test's fake (sdk/wren/runtime/test-news.ts).
//
// The room is what native Beacon speaks, channel for channel (names fit the
// 12-byte limit):
//   evt   — a signed post, broadcast when published; followers verify and
//           cache it.
//   hello — `{ pubkey, screenName }`: who a peer is. Sent on joining and to
//           each peer that comes in. Once the peer has proven the key it is
//           on the roster of reachable feeds: its name is shown, and it is
//           asked for that person's posts.
//   freq  — `{ reqId, sinceTs }`: "send me your posts since sinceTs".
//   fresp — `{ reqId, events }`: the answer, from the peer that was asked,
//           each event checked like evt.
// Posts are signed by the desktop (no program prefix), as native Beacon
// signs them, so either version reads the other's.

import { shownName } from "../../../std/shown-name.ts";
import type { JsonValue } from "../../../std/json-value.ts";
import { markdownDocument } from "../../../gui/styled-document.ts";
import {
  ARTICLE_CSS,
  markdownContainsHtml,
  mdToHtml,
  wrapMarkdownHtml,
} from "../../../lib/markdown.ts";
import { absolutizeItemHtml, looksLikeFeedUrl, type RssFeed } from "../../../lib/rss.ts";
import type {
  NewsArticle,
  NewsChange,
  NewsHeadline,
  NewsLinkTarget,
  NewsSummary,
} from "../../yorenews.ts";
import {
  discoveredFeeds,
  eventsForFeed,
  isPeerFeedId,
  maybeBackfill,
  parseFollowTarget,
  refreshAll,
  searchEvents,
  totalUnread,
  unreadCountFor,
} from "./feeds.ts";
import { EVENT_KINDS, makeEvent, verifyEvent } from "./protocol.ts";
import type { NewsStorage, StoredFeed, StoredPost } from "./store.ts";

/** The built-in Development Blog, a feed that ships with the site. */
export const BLOG_FEED_URL = "blog/feed.xml";
/** How many cached posts a reader starts with. */
const HYDRATE_LIMIT = 500;
/** How long a backfill waits for its answer. */
const BACKFILL_TIMEOUT_MS = 8000;

/** The `yore-beacon` room, as the core uses it. */
export interface NewsRoom {
  send(channel: string, data: JsonValue, to?: string): void;
  onMessage(channel: string, handler: (data: JsonValue, from: string) => void): void;
  onJoin(handler: (peer: string) => void): void;
  onLeave(handler: (peer: string) => void): void;
  /** Asks `peer`, who says it goes by `pubkey`, to prove it. */
  askKey(peer: string, pubkey: string): void;
  /** The key `peer` has proven on its connection, or null. */
  keyOf(peer: string): string | null;
  /** `handler` hears of each peer whose proof came or went. */
  onKey(handler: (peer: string) => void): void;
  leave(): void;
}

/** Who the user is, as the room hears it. */
export interface NewsIdentity {
  readonly pubkey: string;
  readonly screenName: string;
}

/** Everything the core needs from outside. */
export interface NewsDeps {
  readonly storage: NewsStorage;
  identity(): Promise<NewsIdentity>;
  /** Signs as the user, with no program prefix (the wire format). */
  sign(message: Uint8Array): Promise<string>;
  join(): Promise<NewsRoom>;
  fetchFeed(url: string): Promise<RssFeed>;
  now(): number;
  /** A link a person can follow from outside the desktop. */
  externalLink(internalUrl: string): string;
  networkState(): string;
  onNetworkState(handler: () => void): () => void;
  noteActivity(): void;
  wait(ms: number): Promise<void>;
  requestId(): string;
  /** Says a background step failed (the console, or a test's log). */
  warn(message: string, error: unknown): void;
}

interface RosterPeer {
  readonly peerId: string;
  readonly pubkey: string;
  readonly screenName: string;
}

/** One desktop's YoreNews reader. */
export interface NewsCore {
  start(): Promise<void>;
  stop(): void;
  /** Whether background work, or a change not yet announced, is under way. */
  busy(): boolean;
  onChange(handler: (change: NewsChange) => void): () => void;
  summary(): NewsSummary;
  headlines(feed: string, query: string): NewsHeadline[];
  unreadIn(feed: string): string[];
  article(id: string): NewsArticle | null;
  preview(title: string, body: string): NewsArticle;
  followProblem(target: string): string | null;
  follow(target: string): Promise<string>;
  unfollow(id: string): Promise<void>;
  isFollowing(id: string): boolean;
  markRead(id: string, read: boolean): Promise<void>;
  markFeedRead(feed: string): Promise<void>;
  publish(title: string, body: string): Promise<string>;
  deletePost(id: string): Promise<void>;
  refresh(): Promise<number>;
  postLink(id: string): string;
  feedLink(): string;
  linkFollows(url: string): string | null;
  openLink(url: string): Promise<NewsLinkTarget>;
}

type JsonRecord = { readonly [key: string]: JsonValue };

function asRecord(value: JsonValue): JsonRecord | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  return value as JsonRecord;
}

/** A verified post as it is kept: only the fields the wire format has. */
function storedFrom(event: JsonRecord): StoredPost | null {
  const { id, author, ts, title, body, v, kind, sig } = event;
  if (typeof id !== "string" || typeof author !== "string" || typeof ts !== "number") return null;
  return {
    id,
    author,
    ts,
    ...(typeof title === "string" ? { title } : {}),
    ...(typeof body === "string" ? { body } : {}),
    ...(typeof v === "number" ? { v } : {}),
    ...(typeof kind === "string" ? { kind } : {}),
    ...(typeof sig === "string" ? { sig } : {}),
  };
}

/** A post on the wire: every field it has, none it lacks. */
function postJson(post: StoredPost): JsonValue {
  const out: Record<string, JsonValue> = { id: post.id, author: post.author, ts: post.ts };
  for (const key of ["title", "body", "v", "kind", "sig", "format", "baseUrl", "link"] as const) {
    const value = post[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

const HEX64 = /^[0-9a-f]{64}$/;

export function createNewsCore(deps: NewsDeps): NewsCore {
  const known = new Map<string, StoredPost>();
  const readIds = new Set<string>();
  /** Who each peer says it is, by peer id. */
  const said = new Map<string, RosterPeer>();
  const backfilled = new Set<string>();
  const pending = new Map<string, { resolve(n: number): void; count: number; from: string }>();
  const handlers = new Set<(change: NewsChange) => void>();
  let feeds: StoredFeed[] = [];
  let loading: string[] = [];
  let me: NewsIdentity = { pubkey: "", screenName: "" };
  let room: NewsRoom | null = null;
  let stopped = false;
  const isStopped = () => stopped;
  let starting: Promise<void> | null = null;
  let offNetwork: (() => void) | null = null;
  let queued: { posts: boolean; read: boolean; feeds: boolean } | null = null;

  function changed(what: Partial<NewsChange>): void {
    if (stopped) return;
    if (!queued) {
      queued = { posts: false, read: false, feeds: false };
      queueMicrotask(() => {
        const change = queued;
        queued = null;
        if (!change || stopped) return;
        // A handler may stop listening while the change is announced.
        for (const handler of Array.from(handlers)) handler(change);
      });
    }
    if (what.posts) queued.posts = true;
    if (what.read) queued.read = true;
    if (what.feeds) queued.feeds = true;
  }

  const subSet = () => new Set(feeds.map((f) => f.id));
  const posts = () => [...known.values()];
  /** The peers that have proven who they say they are. */
  const rosterList = () => [...said.values()].filter((p) => room?.keyOf(p.peerId) === p.pubkey);
  const peerOf = (pubkey: string) => rosterList().find((p) => p.pubkey === pubkey);

  function nameFor(feedId: string): string {
    if (me.pubkey && feedId === me.pubkey) return me.screenName || "You";
    const screenName = shownName(peerOf(feedId)?.screenName);
    if (screenName) return screenName;
    const feed = feeds.find((f) => f.id === feedId);
    const title = shownName(feed?.title, 120);
    if (title) return title;
    // A peer feed is a pubkey (shown short); an RSS feed is its URL, whole.
    return isPeerFeedId(feedId) ? feedId.slice(0, 8) : feedId;
  }

  function relTime(ts: number): string {
    const secs = Math.max(0, Math.round((deps.now() - ts) / 1000));
    if (secs < 60) return `${String(secs)}s`;
    if (secs < 3600) return `${String(Math.floor(secs / 60))}m`;
    if (secs < 86400) return `${String(Math.floor(secs / 3600))}h`;
    return `${String(Math.floor(secs / 86400))}d`;
  }

  // RSS items carry real-world instants unrelated to the desktop's (mockable)
  // clock: they show their calendar day, not an "ago".
  function timeLabel(post: StoredPost): string {
    if (isPeerFeedId(post.author)) return relTime(post.ts);
    if (!post.ts) return "";
    const day = new Date(post.ts);
    return Number.isFinite(day.getTime()) ? day.toISOString().slice(0, 10) : "";
  }

  function fullTime(ts: number): string {
    const when = new Date(ts);
    return Number.isFinite(when.getTime()) ? when.toLocaleString() : "";
  }

  // ---- the room ---------------------------------------------------------

  function hello(to?: string): void {
    room?.send("hello", { pubkey: me.pubkey, screenName: me.screenName }, to);
  }

  async function ingest(event: JsonValue): Promise<StoredPost | null> {
    if (!(await verifyEvent(event))) return null;
    const record = asRecord(event);
    const post = record && storedFrom(record);
    if (!post) return null;
    deps.noteActivity();
    await deps.storage.putSeen([post]);
    if (!known.has(post.id)) {
      known.set(post.id, post);
      changed({ posts: true, read: true, feeds: true });
    }
    return post;
  }

  async function backfillFrom(pubkey: string, sinceTs: number): Promise<number> {
    const peerId = peerOf(pubkey)?.peerId;
    if (!room || !peerId) return 0;
    const reqId = deps.requestId();
    const done = new Promise<number>((resolve) => {
      pending.set(reqId, { resolve, count: 0, from: peerId });
    });
    room.send("freq", { reqId, sinceTs: sinceTs || 0 }, peerId);
    const count = await Promise.race([done, deps.wait(BACKFILL_TIMEOUT_MS).then(() => 0)]);
    pending.delete(reqId);
    return count;
  }

  function catchUp(): Promise<void> {
    return maybeBackfill(rosterList(), subSet(), posts(), backfilled, backfillFrom);
  }

  /** Background steps still running (a post arriving, a backfill, a feed loading). */
  let running = 0;
  function background(step: Promise<unknown>, what: string): void {
    running++;
    step
      .catch((error: unknown) => {
        deps.warn(`[yorenews] ${what} failed`, error);
      })
      .finally(() => {
        running--;
      });
  }

  function rosterChanged(): void {
    if (stopped) return;
    changed({ feeds: true, posts: true });
    background(catchUp(), "catching up");
  }

  function wire(joined: NewsRoom): void {
    joined.onMessage("evt", (data) => {
      background(ingest(data), "receiving a post");
    });
    joined.onMessage("hello", (data, peerId) => {
      const hi = asRecord(data);
      const pubkey = hi?.pubkey;
      if (typeof pubkey !== "string" || !HEX64.test(pubkey)) return;
      // As it was sent: following the person stores it.
      const screenName = typeof hi?.screenName === "string" ? hi.screenName.slice(0, 256) : "";
      said.set(peerId, { peerId, pubkey, screenName });
      joined.askKey(peerId, pubkey);
      rosterChanged();
    });
    joined.onKey((peerId) => {
      if (said.has(peerId)) rosterChanged();
    });
    joined.onMessage("freq", (data, peerId) => {
      const req = asRecord(data);
      const reqId = typeof req?.reqId === "string" ? req.reqId : "";
      const sinceTs = typeof req?.sinceTs === "number" ? req.sinceTs : 0;
      background(
        deps.storage.mine(sinceTs).then((events) => {
          joined.send("fresp", { reqId, events: events.map(postJson) }, peerId);
        }),
        "answering a backfill",
      );
    });
    joined.onMessage("fresp", (data, peerId) => {
      const resp = asRecord(data);
      const reqId = typeof resp?.reqId === "string" ? resp.reqId : "";
      const waiting = pending.get(reqId);
      if (!waiting || waiting.from !== peerId) return;
      deps.noteActivity();
      const listed = resp?.events;
      const events: readonly JsonValue[] = Array.isArray(listed) ? listed : [];
      background(
        (async () => {
          for (const event of events) if (await ingest(event)) waiting.count++;
          waiting.resolve(waiting.count);
          pending.delete(reqId);
        })(),
        "reading a backfill",
      );
    });
    joined.onJoin((peerId) => {
      hello(peerId);
    });
    joined.onLeave((peerId) => {
      said.delete(peerId);
      changed({ feeds: true, posts: true });
    });
  }

  // ---- feeds ------------------------------------------------------------

  async function loadFeeds(): Promise<void> {
    feeds = await deps.storage.feeds();
    changed({ feeds: true, posts: true, read: true });
  }

  async function subscribe(id: string, title: string, kind: "peer" | "rss"): Promise<void> {
    const list = await deps.storage.feeds();
    const existing = list.find((f) => f.id === id);
    if (existing) {
      if (!title || existing.title === title) return;
      await deps.storage.saveFeeds(list.map((f) => (f.id === id ? { ...f, title } : f)));
    } else {
      await deps.storage.saveFeeds([...list, { id, kind, title, addedAt: deps.now() }]);
    }
    await loadFeeds();
  }

  async function seedBlog(): Promise<void> {
    if (await deps.storage.meta("rssBlogSeeded")) return;
    await deps.storage.setMeta("rssBlogSeeded", 1);
    await subscribe(BLOG_FEED_URL, "Development Blog", "rss");
  }

  async function refreshRss(): Promise<number> {
    let added = 0;
    for (const feed of feeds.filter((f) => f.kind === "rss")) {
      if (stopped) break;
      loading = [...loading, feed.id];
      changed({ feeds: true });
      try {
        const fetched = await deps.fetchFeed(feed.id);
        // Read again: stop() may have run while the feed loaded.
        if (isStopped()) break;
        // The channel's title names a feed that has none yet.
        if (fetched.title && !feed.title) await subscribe(feed.id, fetched.title, "rss");
        const fresh: StoredPost[] = [];
        for (const item of fetched.items) {
          // A stable guid may carry edited content (the blog's guid is the
          // post's slug): a change replaces the post in place, and read
          // marks key on the id, so a correction is not unread again.
          const prev = known.get(item.id);
          if (
            prev &&
            prev.title === item.title &&
            prev.body === item.body &&
            prev.ts === item.ts &&
            prev.link === item.link &&
            prev.format === item.format &&
            prev.baseUrl === item.baseUrl
          )
            continue;
          const post: StoredPost = {
            id: item.id,
            author: item.author,
            ts: item.ts,
            title: item.title,
            body: item.body,
            format: item.format,
            ...(item.baseUrl ? { baseUrl: item.baseUrl } : {}),
            ...(item.link ? { link: item.link } : {}),
          };
          known.set(post.id, post);
          fresh.push(post);
        }
        added += fresh.length;
        // Shown per feed, before it is cached: a big first import waits for
        // neither the write nor slower feeds.
        if (fresh.length) changed({ posts: true, read: true, feeds: true });
        await deps.storage.putSeen(fresh);
      } catch (error) {
        deps.warn(`[yorenews] could not refresh ${feed.id}`, error);
      } finally {
        loading = loading.filter((id) => id !== feed.id);
        changed({ feeds: true });
      }
    }
    return added;
  }

  async function followPeer(pubkey: string): Promise<void> {
    await subscribe(pubkey, peerOf(pubkey)?.screenName ?? "", "peer");
    backfilled.delete(pubkey);
    await catchUp();
  }

  // ---- articles ---------------------------------------------------------

  function render(
    base: Omit<NewsArticle, "document" | "html">,
    body: string,
    format: string | undefined,
    baseUrl: string | undefined,
  ): NewsArticle {
    // Authored HTML (and Markdown carrying HTML) is shown in a sandboxed
    // page; plain Markdown is a styled document.
    const needsHtml = format === "html" || markdownContainsHtml(body);
    if (!needsHtml) return { ...base, document: markdownDocument(body, baseUrl), html: "" };
    const raw = format === "html" ? body : mdToHtml(body);
    const resolved = baseUrl
      ? absolutizeItemHtml(raw, (relative) => new URL(relative, baseUrl).href)
      : raw;
    return { ...base, document: { blocks: [] }, html: wrapMarkdownHtml(resolved, ARTICLE_CSS) };
  }

  // ---- the core ---------------------------------------------------------

  async function start(): Promise<void> {
    me = await deps.identity();
    for (const id of await deps.storage.readIds()) readIds.add(id);
    for (const post of await deps.storage.seen(HYDRATE_LIMIT)) known.set(post.id, post);
    // Your own posts always load, however many newer ones the cache holds.
    for (const post of await deps.storage.mine(0)) known.set(post.id, post);
    try {
      await seedBlog();
    } catch (error) {
      deps.warn("[yorenews] could not add the Development Blog", error);
    }
    await loadFeeds();
    offNetwork = deps.onNetworkState(() => {
      changed({ feeds: true });
    });
    // RSS feeds need no room: they load whether or not YoreNet does.
    background(refreshRss(), "refreshing feeds");
    background(
      deps.join().then((joined) => {
        if (stopped) {
          joined.leave();
          return;
        }
        room = joined;
        wire(joined);
        hello();
      }),
      "joining YoreNews",
    );
  }

  return {
    start() {
      return (starting ??= start());
    },
    busy: () => running > 0 || queued !== null,
    stop() {
      stopped = true;
      room?.leave();
      room = null;
      offNetwork?.();
      handlers.clear();
      pending.clear();
    },
    onChange(handler) {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    summary() {
      const subs = subSet();
      const all = posts();
      const discover = discoveredFeeds(all, me.pubkey, rosterList(), nameFor)
        .filter((f) => !subs.has(f.pubkey))
        .map((f) => ({ pubkey: f.pubkey, name: nameFor(f.pubkey), online: f.online }));
      return {
        allUnread: unreadCountFor(all, "all", me.pubkey, subs, readIds),
        publicUnread: unreadCountFor(all, "public", me.pubkey, subs, readIds),
        totalUnread: totalUnread(all, me.pubkey, subs, readIds),
        feeds: feeds.map((f) => ({
          id: f.id,
          kind: f.kind,
          title: nameFor(f.id),
          unread: unreadCountFor(all, f.id, me.pubkey, subs, readIds),
        })),
        discover,
        online: rosterList().length,
        network: deps.networkState(),
        loading: loading.map(nameFor),
        loadingIds: [...loading],
      };
    },
    headlines(feed, query) {
      return searchEvents(eventsForFeed(posts(), feed, me.pubkey, subSet()), query).map((p) => ({
        id: p.id,
        title: p.title || "(untitled)",
        byline: `${nameFor(p.author)} · ${timeLabel(p)}`,
        mine: p.author === me.pubkey,
      }));
    },
    unreadIn(feed) {
      return eventsForFeed(posts(), feed, me.pubkey, subSet())
        .filter((p) => !readIds.has(p.id))
        .map((p) => p.id);
    },
    article(id) {
      const post = known.get(id);
      if (!post) return null;
      const peer = isPeerFeedId(post.author);
      const mine = post.author === me.pubkey;
      return render(
        {
          id: post.id,
          feed: post.author,
          title: post.title || "(untitled)",
          author: nameFor(post.author),
          byline: `${nameFor(post.author)} · ${peer ? fullTime(post.ts) : timeLabel(post)}`,
          mine,
          followable: peer && !mine && !subSet().has(post.author),
          read: readIds.has(post.id),
          link: post.link ?? null,
        },
        post.body ?? "",
        post.format,
        post.baseUrl,
      );
    },
    preview(title, body) {
      return render(
        {
          id: "",
          feed: me.pubkey,
          title: title.trim() || "(untitled)",
          author: nameFor(me.pubkey),
          byline: nameFor(me.pubkey),
          mine: true,
          followable: false,
          read: true,
          link: null,
        },
        body,
        "md",
        undefined,
      );
    },
    followProblem(target) {
      const text = target.trim();
      if (looksLikeFeedUrl(text)) return null;
      const pubkey = parseFollowTarget(text);
      if (!pubkey) return "That doesn't look like a feed pubkey, follow link, or RSS URL.";
      if (pubkey === me.pubkey) return "That's your own feed.";
      return null;
    },
    async follow(target) {
      const text = target.trim();
      if (looksLikeFeedUrl(text)) {
        await subscribe(text, "", "rss");
        await refreshRss();
        return text;
      }
      const pubkey = parseFollowTarget(text);
      if (!pubkey)
        throw new Error("That doesn't look like a feed pubkey, follow link, or RSS URL.");
      if (pubkey === me.pubkey) throw new Error("That's your own feed.");
      await followPeer(pubkey);
      return pubkey;
    },
    async unfollow(id) {
      const list = await deps.storage.feeds();
      const next = list.filter((f) => f.id !== id);
      if (next.length === list.length) return;
      await deps.storage.saveFeeds(next);
      await loadFeeds();
    },
    isFollowing(id) {
      return subSet().has(id);
    },
    async markRead(id, read) {
      if (readIds.has(id) === read) return;
      if (read) readIds.add(id);
      else readIds.delete(id);
      changed({ read: true });
      await deps.storage.setRead([id], read);
    },
    async markFeedRead(feed) {
      const ids = eventsForFeed(posts(), feed, me.pubkey, subSet())
        .map((p) => p.id)
        .filter((id) => !readIds.has(id));
      if (!ids.length) return;
      for (const id of ids) readIds.add(id);
      changed({ read: true });
      await deps.storage.setRead(ids, true);
    },
    async publish(title, body) {
      me = await deps.identity();
      const event = await makeEvent(
        { kind: EVENT_KINDS.POST, author: me.pubkey, ts: deps.now(), title, body },
        (message) => deps.sign(message),
      );
      await deps.storage.putMine(event);
      await deps.storage.putSeen([event]);
      room?.send("evt", postJson(event));
      known.set(event.id, event);
      readIds.add(event.id);
      changed({ posts: true, read: true, feeds: true });
      await deps.storage.setRead([event.id], true);
      return event.id;
    },
    async deletePost(id) {
      const post = known.get(id);
      if (!post || post.author !== me.pubkey) return;
      await deps.storage.deleteMine(id);
      known.delete(id);
      readIds.delete(id);
      changed({ posts: true, read: true, feeds: true });
    },
    async refresh() {
      const peers = await refreshAll(rosterList(), subSet(), posts(), backfillFrom);
      return peers + (await refreshRss());
    },
    postLink(id) {
      const post = known.get(id);
      if (!post) return "";
      // A YoreNet post is a beacon: link; an RSS item its own link.
      return isPeerFeedId(post.author)
        ? deps.externalLink(`beacon:post?k=${post.author}&id=${post.id}`)
        : (post.link ?? post.author);
    },
    feedLink() {
      return me.pubkey ? deps.externalLink(`beacon:follow?k=${me.pubkey}`) : "";
    },
    linkFollows(url) {
      const postId = /[?&]id=([0-9a-f]{64})/.exec(url)?.[1] ?? null;
      if (postId && known.has(postId)) return null;
      const author = parseFollowTarget(url);
      return author && author !== me.pubkey && !subSet().has(author) ? author : null;
    },
    async openLink(url) {
      const postId = /[?&]id=([0-9a-f]{64})/.exec(url)?.[1] ?? null;
      const author = parseFollowTarget(url);
      if (postId) {
        if (known.has(postId)) return { post: postId, feed: null };
        if (author && author !== me.pubkey) {
          // Not here yet: follow its author, so it is backfilled.
          await followPeer(author);
          return known.has(postId) ? { post: postId, feed: null } : { post: null, feed: author };
        }
        return { post: null, feed: null };
      }
      if (author && author !== me.pubkey) {
        await followPeer(author);
        return { post: null, feed: author };
      }
      return { post: null, feed: null };
    },
  };
}
