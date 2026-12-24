// store.ts — Chirp's reactive domain model. DOM-free (no-DOM gate): it owns the
// in-memory event/profile caches, the follow/block/mute sets, and the derived
// feed/notification/count selectors as Solid signals, and it bridges the
// `service/` modules (net, store, lists, interactions, notifications). The
// toolkit view (view.ts) wraps these selectors in `each()`/`bindText` bindings;
// index.ts drives ingest from the net subscriptions.
//
// No module-level mutable state: `createChirpStore()` builds a fresh instance
// per app launch (the factory-closure rule), so a re-launch starts clean.

import { createReadUrl } from "../../sdk/system/files/read-url.ts";
import { computed, type ReadSignal, signal, type Signal } from "../../sdk/std/signal.ts";
import { currentIdentity as current } from "../../sdk/system/identity.ts";
import { now } from "../../sdk/std/time.ts";
import { identiconSvg } from "../../sdk/std/identicon.ts";
import { likedBy, likesFor, repliesTo, repostsFor, topLevelPosts } from "./service/interactions.ts";
import { notificationsFor, unreadCount } from "./service/notifications.ts";
import { matchesQuery, parseHashtags } from "./service/protocol.ts";
import { getAllProfiles, getLastReadTs, getMedia, getSeen, hasMedia } from "./service/store.ts";
import { getBlocks, getFollows, getMutes } from "./service/lists.ts";
import { requestMedia as netRequestMedia } from "./service/net.ts";

export interface ChirpEvent {
  id: string;
  kind: string;
  author: string;
  ts: number;
  text?: string;
  replyTo?: string;
  target?: string;
  comment?: string;
  media?: { hash: string; mime: string; w?: number; h?: number; url?: string };
  [k: string]: unknown;
}

export interface ProfileEvent {
  author: string;
  ts: number;
  name?: string;
  bio?: string;
  links?: string[];
  avatar?: { hash: string; mime: string; w?: number; h?: number };
  picture?: string;
  nip05?: string;
  [k: string]: unknown;
}

export interface RosterEntry {
  pubkey: string;
  screenName?: string;
}

export interface Notification {
  id: string;
  kind: string;
  event: ChirpEvent;
  targetId?: string;
}

export interface ChirpStore {
  // Version signals — bump to invalidate derived selectors.
  eventsVersion: ReadSignal<number>;
  filtersVersion: ReadSignal<number>;
  profilesVersion: ReadSignal<number>;
  rosterVersion: ReadSignal<number>;
  lastReadTs: Signal<number>;

  knownEvents: Map<string, ChirpEvent>;
  me(): { pubkey: string; screenName?: string | null } | null;

  ingestEvent(ev: ChirpEvent | null | undefined): void;
  ingestProfile(ev: ProfileEvent | null | undefined): void;
  touchProfiles(): void;
  setRoster(r: RosterEntry[] | null | undefined): void;
  getRosterList(): RosterEntry[];
  profileFor(pk: string): ProfileEvent | undefined;

  refreshFollows(): Promise<void>;
  refreshBlocks(): Promise<void>;
  refreshMutes(): Promise<void>;
  followSetHas(pk: string): boolean;
  blockSetHas(pk: string): boolean;
  muteSetHas(pk: string): boolean;
  getFollowsList(): RosterEntry[];
  hydrate(): Promise<void>;

  // Derived feeds (read version signals; safe to wrap in computed()).
  firehose(): ChirpEvent[];
  following(): ChirpEvent[];
  profileFeed(pk: string): ChirpEvent[];
  threadReplies(id: string): ChirpEvent[];
  hashtagFeed(tag: string): ChirpEvent[];
  searchLocal(q: string): ChirpEvent[];
  listFeed(members: Set<string>): ChirpEvent[];
  notifications(): Notification[];
  unread(): number;

  // Per-post interaction counts + state.
  replyCount(id: string): number;
  repostCount(id: string): number;
  likeCount(id: string): number;
  likedByMe(id: string): boolean;

  nameForAuthor(pk: string): string;
  feedHidden(pk: string): boolean;
  lastTsForAuthor(pk: string): number;
  followedPubkeys(): string[];

  // Async avatar resolution (returns URLs/data-URIs; DOM-free).
  identiconDataUri(pk: string, size: number): Promise<string>;
  customAvatarUrl(pk: string): Promise<string | null>;
  revokeAvatarUrls(): void;
}

export function createChirpStore(): ChirpStore {
  const eventsVersion = signal(0);
  const filtersVersion = signal(0);
  const profilesVersion = signal(0);
  const rosterVersion = signal(0);
  const lastReadTs = signal(0);

  const knownEvents = new Map<string, ChirpEvent>();
  const profiles = new Map<string, ProfileEvent>();
  let roster: RosterEntry[] = [];
  let followSet = new Set<string>();
  let followsList: RosterEntry[] = [];
  let blockSet = new Set<string>();
  let muteSet = new Set<string>();

  // Avatar caches: identicon data-URIs by pubkey|size, custom avatar object
  // URLs by media hash (revoked together on quit).
  const identiconCache = new Map<string, Promise<string>>();
  const avatarUrlCache = new Map<string, string>();

  const bump = (s: Signal<number>) => {
    s.set(s.get() + 1);
  };
  const me = () => current();

  const allEvents = (): ChirpEvent[] => [...knownEvents.values()];

  function feedHidden(pk: string): boolean {
    filtersVersion.get();
    return blockSet.has(pk) || muteSet.has(pk);
  }

  function nameForAuthor(pk: string): string {
    rosterVersion.get();
    profilesVersion.get();
    const m = me();
    if (m && m.pubkey === pk) return m.screenName || "";
    const r = roster.find((x) => x.pubkey === pk);
    if (r && r.screenName) return r.screenName;
    const p = profiles.get(pk);
    return p && p.name ? p.name : "";
  }

  function firehose(): ChirpEvent[] {
    eventsVersion.get();
    filtersVersion.get();
    return allEvents()
      .filter((e) => !feedHidden(e.author))
      .filter((e) => (e.kind === "post" && !e.replyTo) || e.kind === "repost")
      .sort((a, b) => b.ts - a.ts);
  }

  function following(): ChirpEvent[] {
    eventsVersion.get();
    filtersVersion.get();
    return allEvents()
      .filter((e) => (e.kind === "post" && !e.replyTo) || e.kind === "repost")
      .filter((e) => followSet.has(e.author))
      .filter((e) => !feedHidden(e.author))
      .sort((a, b) => b.ts - a.ts);
  }

  function profileFeed(pk: string): ChirpEvent[] {
    eventsVersion.get();
    filtersVersion.get();
    return allEvents()
      .filter((e) => (e.kind === "post" && !e.replyTo) || e.kind === "repost")
      .filter((e) => e.author === pk)
      .filter((e) => !blockSet.has(e.author))
      .sort((a, b) => b.ts - a.ts);
  }

  function threadReplies(id: string): ChirpEvent[] {
    eventsVersion.get();
    return repliesTo(allEvents(), id);
  }

  function hashtagFeed(tag: string): ChirpEvent[] {
    eventsVersion.get();
    filtersVersion.get();
    return topLevelPosts(allEvents())
      .filter((e) => !feedHidden(e.author))
      .filter((e) =>
        parseHashtags(e.text || "")
          .map((t: string) => t.toLowerCase())
          .includes(tag),
      );
  }

  function searchLocal(q: string): ChirpEvent[] {
    eventsVersion.get();
    filtersVersion.get();
    return allEvents()
      .filter((e) => matchesQuery(e, q))
      .filter((e) => !feedHidden(e.author))
      .sort((a, b) => b.ts - a.ts);
  }

  function listFeed(members: Set<string>): ChirpEvent[] {
    eventsVersion.get();
    filtersVersion.get();
    return topLevelPosts(allEvents())
      .filter((e) => members.has(e.author))
      .filter((e) => !feedHidden(e.author));
  }

  function notifications(): Notification[] {
    eventsVersion.get();
    filtersVersion.get();
    const m = me();
    if (!m) return [];
    return notificationsFor(allEvents(), m.pubkey, m.screenName || "").filter(
      (n: Notification) => !feedHidden(n.event.author),
    );
  }

  return {
    eventsVersion,
    filtersVersion,
    profilesVersion,
    rosterVersion,
    lastReadTs,
    knownEvents,
    me,

    ingestEvent(ev) {
      if (!ev || knownEvents.has(ev.id)) return;
      knownEvents.set(ev.id, ev);
      bump(eventsVersion);
    },

    ingestProfile(ev) {
      if (!ev || typeof ev.author !== "string") return;
      const existing = profiles.get(ev.author);
      if (existing && typeof existing.ts === "number" && existing.ts >= ev.ts) return;
      profiles.set(ev.author, ev);
      bump(profilesVersion);
    },
    touchProfiles: () => {
      bump(profilesVersion);
    },

    setRoster(r) {
      roster = r || [];
      bump(rosterVersion);
    },
    getRosterList: () => {
      rosterVersion.get();
      return roster;
    },
    profileFor: (pk) => {
      profilesVersion.get();
      return profiles.get(pk);
    },

    async refreshFollows() {
      const list = await getFollows();
      followsList = list.map((f: RosterEntry) => ({ pubkey: f.pubkey, screenName: f.screenName }));
      followSet = new Set(list.map((f: { pubkey: string }) => f.pubkey));
      bump(filtersVersion);
    },
    async refreshBlocks() {
      blockSet = new Set((await getBlocks()).map((b: { pubkey: string }) => b.pubkey));
      bump(filtersVersion);
    },
    async refreshMutes() {
      muteSet = new Set((await getMutes()).map((m: { pubkey: string }) => m.pubkey));
      bump(filtersVersion);
    },
    followSetHas: (pk) => {
      filtersVersion.get();
      return followSet.has(pk);
    },
    blockSetHas: (pk) => {
      filtersVersion.get();
      return blockSet.has(pk);
    },
    muteSetHas: (pk) => {
      filtersVersion.get();
      return muteSet.has(pk);
    },
    getFollowsList: () => followsList,

    async hydrate() {
      for (const p of await getAllProfiles()) profiles.set(p.author, p);
      bump(profilesVersion);
      const cached = await getSeen({ limit: 200 });
      for (const ev of cached.slice().reverse()) {
        if (!knownEvents.has(ev.id)) knownEvents.set(ev.id, ev);
      }
      bump(eventsVersion);
      await this.refreshFollows();
      await this.refreshBlocks();
      await this.refreshMutes();
      lastReadTs.set(await getLastReadTs());
    },

    firehose,
    following,
    profileFeed,
    threadReplies,
    hashtagFeed,
    searchLocal,
    listFeed,
    notifications,
    unread() {
      return unreadCount(notifications(), lastReadTs.get());
    },

    replyCount(id) {
      eventsVersion.get();
      return repliesTo(allEvents(), id).length;
    },
    repostCount(id) {
      eventsVersion.get();
      return repostsFor(allEvents(), id).length;
    },
    likeCount(id) {
      eventsVersion.get();
      return likesFor(allEvents(), id).length;
    },
    likedByMe(id) {
      eventsVersion.get();
      const m = me();
      return !!(m && likedBy(allEvents(), id, m.pubkey));
    },

    nameForAuthor,
    feedHidden,
    lastTsForAuthor(pk) {
      let max = 0;
      for (const e of knownEvents.values()) if (e.author === pk && e.ts > max) max = e.ts;
      return max;
    },
    followedPubkeys: () => [...followSet],

    identiconDataUri(pk, size) {
      const key = `${pk}|${String(size)}`;
      let p = identiconCache.get(key);
      if (!p) {
        p = identiconSvg(pk, size).then(
          (svg: string) => "data:image/svg+xml;utf8," + encodeURIComponent(svg),
        );
        identiconCache.set(key, p);
      }
      return p;
    },

    async customAvatarUrl(pk) {
      profilesVersion.get();
      const prof = profiles.get(pk);
      // Prefer kind:0 picture URL (COEP-safe via media proxy / blob).
      const picture =
        prof && typeof (prof as { picture?: string }).picture === "string"
          ? (prof as { picture: string }).picture
          : null;
      if (picture && /^https?:\/\//i.test(picture)) {
        let url = avatarUrlCache.get(picture);
        if (url) return url;
        try {
          const { resolveMediaDisplayUrl } = await import("../../sdk/system/nostr.ts");
          url = await resolveMediaDisplayUrl(picture);
          avatarUrlCache.set(picture, url);
          return url;
        } catch {
          /* fall through to mesh-style avatar ref */
        }
      }
      const ref = prof && prof.avatar;
      if (!ref || !ref.hash) return null;
      let url = avatarUrlCache.get(ref.hash);
      if (url) return url;
      let rec: Awaited<ReturnType<typeof netRequestMedia>> = (await hasMedia(ref.hash))
        ? await getMedia(ref.hash)
        : null;
      if (!rec) rec = await netRequestMedia(pk, ref.hash);
      if (!rec) return null;
      if (rec.url) {
        url = rec.url;
        avatarUrlCache.set(ref.hash, url);
        return url;
      }
      if (rec.blob.size === 0) return null;
      const made = await createReadUrl(rec.blob);
      url = avatarUrlCache.get(ref.hash);
      if (url) {
        made.release();
        return url;
      }
      avatarUrlCache.set(ref.hash, made.url);
      return made.url;
    },

    revokeAvatarUrls() {
      for (const u of avatarUrlCache.values()) URL.revokeObjectURL(u);
      avatarUrlCache.clear();
    },
  };
}

// A stable "now in ms" for relative-time labels (mockable display clock).
export function nowMs(): number {
  return now();
}

// Re-export computed so view/index can build derived signals without a second
// reactive import.
export { computed };
