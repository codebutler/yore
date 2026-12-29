// The microblog core: the notes a desktop knows, who wrote them, who the user
// follows, mutes and blocks, their lists and bookmarks, and what is about
// them. It subscribes to the user's relays while it runs. Everything the
// outside world does (relays, storage, media, the clock) comes in as
// `BlogDeps`, so the same core runs the desktop (microblog.ts builds the real
// deps) and a Wren test's fake (sdk/wren/runtime/test-microblog.ts).
//
// Two clocks: Nostr counts real time and the desktop's calendar reads 2003.
// Events are kept, compared and sent in real time; every time a program sees
// (`at`) is moved onto the desktop's clock, so an age is `Time.now() - at`.

import type { Program } from "../../../system/program/internal/program.ts";
import type {
  DirectMessage,
  NostrEvent,
  NostrFilter,
  NostrNote,
  NostrUri,
} from "../../../system/nostr.ts";
import type {
  MicroblogAuthor,
  MicroblogChange,
  MicroblogCounts,
  MicroblogFeed,
  MicroblogLinkTarget,
  MicroblogList,
  MicroblogMedia,
  MicroblogMention,
  MicroblogMessage,
  MicroblogNote,
  MicroblogPost,
  MicroblogProfile,
  MicroblogProfileEdit,
} from "../../microblog.ts";
import {
  NIP,
  bookmarksFromNote,
  buildDelete,
  buildMetadata,
  buildReaction,
  buildRelayList,
  buildRepost,
  buildTextNote,
  contactsFromNote,
  mutesFromNote,
  noteToBlogEvent,
  noteToProfile,
  type BlogEvent,
  type BlogMedia,
  type BlogProfile,
} from "./events.ts";
import { mediaKind } from "./media.ts";
import { mentionsOf } from "./mentions.ts";
import type { AuthorList, BlogStorage, ListMember } from "./store.ts";
import { matchesQuery, parseHashtags, parseMentions, sanitizeProfile } from "./text.ts";

/** How many cached events a core starts with. */
const HYDRATE_LIMIT = 400;
/** How many strangers' notes the network sample takes. */
const NETWORK_SAMPLE_CAP = 40;
/** How many posts a feed gives. */
const FEED_LIMIT = 200;
/** How many authors one question about names asks for. */
const PROFILE_BATCH = 100;
/** The longest list name kept. */
const LIST_NAME_MAX = 60;
/** How far ahead of real time an event may be dated. One dated years ahead
 *  would sit on top of every feed, and hide each mention after it. */
const CLOCK_SKEW_MS = 15 * 60_000;
const HEX64 = /^[0-9a-f]{64}$/i;

/** A file made ready to post. */
export interface PreparedMedia {
  readonly hash: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
  readonly w?: number;
  readonly h?: number;
}

/** The user's relays, as the core uses them. A write names the program it is
 *  for, so Nostr's own permissions are asked of that program. */
export interface BlogRelays {
  publish(event: NostrEvent, program: Program | undefined): Promise<NostrNote>;
  /** `mustAnswer`: rejects when no relay answered, rather than give nothing. */
  query(filters: readonly NostrFilter[], mustAnswer?: boolean): Promise<NostrNote[]>;
  subscribe(
    filters: readonly NostrFilter[],
    fn: (note: NostrNote) => void,
  ): Promise<{ cancel(): void }>;
  upload(bytes: Uint8Array, mime: string, program: Program | undefined): Promise<string>;
  setRelays(urls: readonly string[], program: Program | undefined): Promise<void>;
  messages(pubkey: string, program: Program | undefined): Promise<readonly DirectMessage[]>;
  sendMessage(pubkey: string, text: string, program: Program | undefined): Promise<void>;
  /** Runs `fn` with who sent each message that comes. */
  watchMessages(fn: (from: string) => void): Promise<{ cancel(): void }>;
}

/** Everything the core needs from outside. */
export interface BlogDeps {
  readonly storage: BlogStorage;
  readonly relays: BlogRelays;
  identity(): Promise<{ readonly pubkey: string; readonly screenName: string }>;
  setScreenName(name: string): Promise<void>;
  /** The desktop's clock (2003), in milliseconds. */
  now(): number;
  /** Real time, in milliseconds. */
  realNow(): number;
  /** Reads a file and makes it ready to post. */
  prepare(path: string): Promise<PreparedMedia>;
  /** Something an Image or a player shows: for bytes kept here, or a remote address. */
  display(media: { readonly bytes: Uint8Array; readonly mime: string } | string): Promise<string>;
  /** Lets go of what `display` gave. */
  release(url: string): void;
  identicon(pubkey: string, size: number): Promise<string>;
  /** What a Nostr link or address names. */
  decode(text: string): NostrUri | null;
  /** Runs `fn` soon: changes that come together are told once. */
  soon(fn: () => void): void;
  /** Says a background step failed (the console, or a test's log). */
  warn(message: string, error: unknown): void;
}

/** One desktop's microblog. */
export interface BlogCore {
  start(): Promise<void>;
  stop(): void;
  /** Whether background work, or a change not yet told, is under way. */
  busy(): boolean;
  onChange(handler: (change: MicroblogChange) => void): () => void;
  me(): MicroblogAuthor;
  feed(feed: MicroblogFeed, key: string): MicroblogPost[];
  load(feed: MicroblogFeed, key: string): Promise<void>;
  note(id: string): MicroblogNote | null;
  counts(ids: readonly string[]): MicroblogCounts[];
  mentions(): MicroblogMention[];
  unread(): number;
  markMentionsRead(): Promise<void>;
  profile(pubkey: string): MicroblogProfile;
  findName(name: string): string;
  names(prefix: string): string[];
  avatar(pubkey: string, size: number): Promise<string>;
  attach(path: string): Promise<MicroblogMedia>;
  mediaSource(media: MicroblogMedia): Promise<string>;
  post(text: string, media: MicroblogMedia | null, program?: Program): Promise<string>;
  reply(id: string, text: string, program?: Program): Promise<string>;
  repost(id: string, comment: string, program?: Program): Promise<string>;
  react(id: string, emoji: string, program?: Program): Promise<void>;
  deleteNote(id: string, program?: Program): Promise<void>;
  setBookmarked(id: string, on: boolean, program?: Program): Promise<void>;
  setFollowing(pubkey: string, on: boolean, program?: Program): Promise<void>;
  setMuted(pubkey: string, on: boolean, program?: Program): Promise<void>;
  setBlocked(pubkey: string, on: boolean): Promise<void>;
  lists(): MicroblogList[];
  createList(name: string): Promise<string>;
  renameList(id: string, name: string): Promise<void>;
  deleteList(id: string): Promise<void>;
  setListed(id: string, pubkey: string, on: boolean): Promise<void>;
  saveProfile(edit: MicroblogProfileEdit, program?: Program): Promise<void>;
  saveRelays(urls: readonly string[], program?: Program): Promise<void>;
  messages(pubkey: string, program?: Program): Promise<MicroblogMessage[]>;
  sendMessage(pubkey: string, text: string, program?: Program): Promise<void>;
  openLink(url: string): Promise<MicroblogLinkTarget>;
}

type Changed = { -readonly [K in keyof MicroblogChange]?: boolean };

/** The first eight digits of a key: what people without a name are called. */
function handleOf(pubkey: string): string {
  return pubkey.slice(0, 8);
}

export function createBlogCore(deps: BlogDeps): BlogCore {
  const { storage, relays } = deps;
  let me = { pubkey: "", screenName: "" };

  // What is known: every event by id, and who answered, liked and reposted
  // each note (a like counts an author once, however often it arrives).
  const known = new Map<string, BlogEvent>();
  const replies = new Map<string, Set<string>>();
  const likes = new Map<string, Set<string>>();
  const reposts = new Map<string, Set<string>>();
  /** Events a program asked for (a search, a thread, someone's notes): shown
   *  where they were asked for, never in the network sample. */
  const aside = new Set<string>();
  /** What authors asked to delete (`<author>/<id>`), so a late copy stays away. */
  const deleted = new Set<string>();
  const profiles = new Map<string, BlogProfile>();
  /** Authors whose profile was asked for. */
  const asked = new Set<string>();
  const wanted = new Set<string>();

  let follows: readonly ListMember[] = [];
  let blocks: readonly ListMember[] = [];
  let mutes: readonly ListMember[] = [];
  let authorLists: readonly AuthorList[] = [];
  let bookmarkIds: readonly string[] = [];
  let lastRead = 0;
  let contactsAt = 0;
  let bookmarksAt = 0;
  let mutesAt = 0;

  let stopped = false;
  const isStopped = () => stopped;
  let starting: Promise<void> | null = null;
  let subscriptions: { cancel(): void }[] = [];
  let followed: { cancel(): void } | null = null;
  let followRun = 0;

  // ---- telling programs -------------------------------------------------

  const handlers = new Set<(change: MicroblogChange) => void>();
  let queued: Changed | null = null;
  let unsaved: BlogEvent[] = [];

  function changed(what: Changed): void {
    if (stopped) return;
    if (queued) {
      Object.assign(queued, what);
      return;
    }
    queued = { ...what };
    deps.soon(() => {
      const change = queued;
      queued = null;
      if (stopped || !change) return;
      flush();
      if (!Object.values(change).some(Boolean)) return;
      for (const handler of handlers)
        handler({
          notes: change.notes ?? false,
          counts: change.counts ?? false,
          people: change.people ?? false,
          lists: change.lists ?? false,
          messages: change.messages ?? false,
        });
    });
  }

  /** Background steps still running. */
  let running = 0;
  function background(step: Promise<unknown>, what: string): void {
    running++;
    step
      .catch((error: unknown) => {
        if (!stopped) deps.warn(`[microblog] ${what} failed`, error);
      })
      .finally(() => {
        running--;
      });
  }

  /** Keeps what came in since the last telling, and asks who wrote it. */
  function flush(): void {
    const events = unsaved;
    unsaved = [];
    if (events.length) background(storage.put(events, me.pubkey), "keeping notes");
    const authors = [...wanted].filter((pk) => !asked.has(pk) && !profiles.has(pk));
    wanted.clear();
    for (let i = 0; i < authors.length; i += PROFILE_BATCH) {
      const batch = authors.slice(i, i + PROFILE_BATCH);
      for (const pk of batch) asked.add(pk);
      background(
        relays.query([{ kinds: [NIP.METADATA], authors: batch }]).then((notes) => {
          for (const note of notes) ingest(note);
        }),
        "asking for names",
      );
    }
  }

  // ---- what comes in ----------------------------------------------------

  function addTo(index: Map<string, Set<string>>, key: string, value: string): void {
    const set = index.get(key);
    if (set) set.add(value);
    else index.set(key, new Set([value]));
  }

  function learn(event: BlogEvent): boolean {
    if (known.has(event.id) || deleted.has(`${event.author}/${event.id}`)) return false;
    known.set(event.id, event);
    if (event.kind === "post" && event.replyTo) addTo(replies, event.replyTo, event.id);
    if (event.kind === "like" && event.target) addTo(likes, event.target, event.author);
    if (event.kind === "repost" && event.target) addTo(reposts, event.target, event.id);
    if (event.author !== me.pubkey) wanted.add(event.author);
    return true;
  }

  function forget(id: string, author: string): boolean {
    deleted.add(`${author}/${id}`);
    const event = known.get(id);
    if (!event || event.author !== author) return false;
    drop(event);
    return true;
  }

  /** Takes an event out of everything known (it may come again). */
  function drop({ id, author, kind, replyTo, target }: BlogEvent): void {
    known.delete(id);
    aside.delete(id);
    if (replyTo) replies.get(replyTo)?.delete(id);
    if (target) {
      if (kind === "like") likes.get(target)?.delete(author);
      if (kind === "repost") reposts.get(target)?.delete(id);
    }
    unsaved = unsaved.filter((e) => e.id !== id);
  }

  function learnProfile(profile: BlogProfile): void {
    const had = profiles.get(profile.author);
    if (had && had.ts >= profile.ts) return;
    profiles.set(profile.author, profile);
    background(storage.putProfiles([profile]), "keeping a profile");
    changed({ people: true });
  }

  const isBlocked = (pubkey: string) => blocks.some((b) => b.pubkey === pubkey);

  /** One Nostr event, from a relay or just published here. */
  function ingest(note: NostrNote, asideOnly = false): BlogEvent | null {
    if (stopped || isBlocked(note.pubkey)) return null;
    const mine = note.pubkey === me.pubkey;
    const at = note.createdAt * 1000;
    if (at > deps.realNow() + CLOCK_SKEW_MS) return null;
    switch (note.kind) {
      case NIP.METADATA: {
        const profile = noteToProfile(note);
        if (profile) learnProfile(profile);
        return null;
      }
      case NIP.CONTACTS:
        // The newest list wins, whichever client made it.
        if (mine && at > contactsAt) {
          contactsAt = at;
          background(
            Promise.all([
              storage.setMeta("contactsAt", at),
              saveFollows(contactsFromNote(note).map(remembered)),
            ]),
            "taking the follow list",
          );
        }
        return null;
      case NIP.MUTE_LIST:
        if (mine && at > mutesAt) {
          mutesAt = at;
          mutes = mutesFromNote(note).map(remembered);
          background(
            Promise.all([storage.setMeta("mutesAt", at), storage.saveList("mutes", mutes)]),
            "taking the mute list",
          );
          changed({ notes: true, people: true });
        }
        return null;
      case NIP.BOOKMARK_LIST:
        if (mine && at > bookmarksAt) {
          bookmarksAt = at;
          bookmarkIds = [...new Set(bookmarksFromNote(note))];
          background(
            Promise.all([
              storage.setMeta("bookmarksAt", at),
              storage.saveList("bookmarks", bookmarkIds),
            ]),
            "taking the bookmarks",
          );
          changed({ notes: true, counts: true });
        }
        return null;
      case NIP.DELETE: {
        const ids = note.tags.flatMap((t) => (t[0] === "e" && t[1] ? [t[1]] : []));
        const gone = ids.filter((id) => forget(id, note.pubkey));
        if (gone.length) {
          background(storage.remove(gone), "removing deleted notes");
          changed({ notes: true, counts: true });
        }
        return null;
      }
      default:
    }
    const event = noteToBlogEvent(note);
    if (!event) return null;
    const had = known.get(event.id);
    if (had) {
      // The network sample may bring what a program had asked for.
      if (!asideOnly && aside.delete(event.id)) changed({ notes: true });
      return had;
    }
    if (!learn(event)) return null;
    if (asideOnly) aside.add(event.id);
    // What was only asked for is not worth a place among what is kept.
    else unsaved.push(event);
    changed(
      event.kind === "post" || event.kind === "repost"
        ? { notes: true, counts: true }
        : // A like is also something in Mentions.
          { counts: true, notes: event.target !== undefined && isMine(event.target) },
    );
    return event;
  }

  const isMine = (id: string) => known.get(id)?.author === me.pubkey;

  // ---- people -----------------------------------------------------------

  function nameOf(pubkey: string): string {
    if (pubkey === me.pubkey && me.screenName) return me.screenName;
    const name = profiles.get(pubkey)?.name;
    if (name) return name;
    for (const list of [follows, mutes, blocks, ...authorLists.map((l) => l.members)]) {
      const kept = list.find((m) => m.pubkey === pubkey)?.screenName;
      if (kept) return kept;
    }
    return handleOf(pubkey);
  }

  function author(pubkey: string): MicroblogAuthor {
    return { pubkey, name: nameOf(pubkey), handle: handleOf(pubkey) };
  }

  /** `pubkey` for a list, under the name it has now. */
  function remembered(pubkey: string): ListMember {
    const name = nameOf(pubkey);
    return { pubkey, screenName: name === handleOf(pubkey) ? "" : name };
  }

  async function saveFollows(list: readonly ListMember[]): Promise<void> {
    follows = list;
    changed({ notes: true, people: true });
    background(followFollows(), "listening to who you follow");
    await storage.saveList("follows", list);
  }

  /** Everyone findable by name: the user's lists, then whoever wrote. */
  function* people(): Generator<{ readonly pubkey: string; readonly name: string }> {
    for (const list of [follows, ...authorLists.map((l) => l.members)])
      for (const m of list) yield { pubkey: m.pubkey, name: nameOf(m.pubkey) };
    for (const [pubkey, profile] of profiles)
      if (profile.name) yield { pubkey, name: profile.name };
  }

  /** A name as an @mention spells it. */
  const spelled = (name: string) => name.replace(/[^\w]/g, "");

  function findName(name: string): string {
    const wantedName = spelled(name.replace(/^@/, "")).toLowerCase();
    if (!wantedName) return "";
    if (spelled(me.screenName).toLowerCase() === wantedName) return me.pubkey;
    for (const p of people()) if (spelled(p.name).toLowerCase() === wantedName) return p.pubkey;
    return "";
  }

  // ---- feeds ------------------------------------------------------------

  const at = (ts: number) => Math.round(ts + deps.now() - deps.realNow());

  function mediaOf(media: BlogMedia): MicroblogMedia {
    return {
      kind: mediaKind(media.mime) ?? "image",
      hash: media.hash,
      mime: media.mime,
      width: media.w ?? 0,
      height: media.h ?? 0,
      url: media.url ?? "",
    };
  }

  function noteOf(event: BlogEvent | undefined): MicroblogNote | null {
    if (event?.kind !== "post" || isBlocked(event.author)) return null;
    return {
      id: event.id,
      author: author(event.author),
      at: at(event.ts),
      text: event.text ?? "",
      replyTo: event.replyTo ?? "",
      media: event.media ? mediaOf(event.media) : null,
      mine: event.author === me.pubkey,
    };
  }

  function postOf(event: BlogEvent): MicroblogPost {
    const repost = event.kind === "repost";
    return {
      id: event.id,
      at: at(event.ts),
      note: noteOf(repost ? known.get(event.target ?? "") : event),
      repostedBy: repost ? author(event.author) : null,
      comment: repost ? (event.comment ?? "") : "",
    };
  }

  /** Muted and blocked people stay out of every feed but their own. */
  const hidden = (pubkey: string) => isBlocked(pubkey) || mutes.some((m) => m.pubkey === pubkey);
  /** A post of its own, or a repost of somebody the user has not hidden. */
  const topLevel = (e: BlogEvent) => {
    if (e.kind === "post") return !e.replyTo;
    const reposted = e.kind === "repost" ? known.get(e.target ?? "") : undefined;
    return e.kind === "repost" && !(reposted && hidden(reposted.author));
  };

  function inFeed(feed: MicroblogFeed, key: string): (event: BlogEvent) => boolean {
    switch (feed) {
      case "home": {
        const people = new Set(follows.map((f) => f.pubkey));
        return (e) => topLevel(e) && people.has(e.author) && !hidden(e.author);
      }
      case "network":
        return (e) => topLevel(e) && !aside.has(e.id) && !hidden(e.author);
      case "author":
        return (e) => topLevel(e) && e.author === key && !isBlocked(e.author);
      case "replies":
        return (e) => e.kind === "post" && e.replyTo === key && !hidden(e.author);
      case "tag": {
        const tag = key.replace(/^#/, "").toLowerCase();
        return (e) =>
          e.kind === "post" &&
          !e.replyTo &&
          !hidden(e.author) &&
          parseHashtags(e.text).includes(tag);
      }
      case "list": {
        const members = new Set(
          authorLists.find((l) => l.id === key)?.members.map((m) => m.pubkey) ?? [],
        );
        return (e) => e.kind === "post" && !e.replyTo && members.has(e.author) && !hidden(e.author);
      }
      case "bookmarks": {
        const ids = new Set(bookmarkIds);
        return (e) => e.kind === "post" && ids.has(e.id);
      }
      case "search":
        return (e) => matchesQuery(e, key) && !hidden(e.author);
    }
  }

  function feedOf(feed: MicroblogFeed, key: string): MicroblogPost[] {
    const wants = inFeed(feed, key);
    const found: BlogEvent[] = [];
    for (const event of known.values()) if (wants(event)) found.push(event);
    // A thread reads downwards; every other feed has the newest on top.
    if (feed === "replies") found.sort((a, b) => a.ts - b.ts);
    else found.sort((a, b) => b.ts - a.ts);
    return found.slice(0, FEED_LIMIT).map(postOf);
  }

  /** What to ask the relays for more of a feed, or null: it is subscribed to. */
  function question(feed: MicroblogFeed, key: string): NostrFilter[] | null {
    const posts = [NIP.TEXT, NIP.REPOST];
    switch (feed) {
      case "home":
      case "network":
        return null;
      case "author":
        return HEX64.test(key)
          ? [
              { kinds: posts, authors: [key], limit: 50 },
              { kinds: [NIP.METADATA], authors: [key] },
            ]
          : null;
      case "replies":
        return [
          { ids: [key] },
          { kinds: [NIP.TEXT, NIP.REPOST, NIP.REACTION], taggedEvents: [key], limit: 200 },
        ];
      case "tag":
        return [{ kinds: [NIP.TEXT], hashtags: [key.replace(/^#/, "").toLowerCase()], limit: 50 }];
      case "list": {
        const members = authorLists.find((l) => l.id === key)?.members.map((m) => m.pubkey) ?? [];
        return members.length ? [{ kinds: [NIP.TEXT], authors: members, limit: 100 }] : null;
      }
      case "bookmarks": {
        const missing = bookmarkIds.filter((id) => !known.has(id));
        return missing.length ? [{ ids: missing }] : null;
      }
      case "search": {
        const q = key.trim();
        if (!q) return null;
        return q.startsWith("#")
          ? question("tag", q)
          : [{ kinds: [NIP.TEXT], search: q, limit: 50 }];
      }
    }
  }

  async function load(feed: MicroblogFeed, key: string): Promise<void> {
    const filters = question(feed, key);
    if (!filters) return;
    for (const note of await relays.query(filters)) ingest(note, true);
  }

  // ---- acting -----------------------------------------------------------

  function wantedNote(id: string): BlogEvent {
    const event = known.get(id);
    if (event?.kind !== "post") throw new Error("That chirp is not here any more.");
    return event;
  }

  /** Publishes, and shows it at once. */
  async function send(event: NostrEvent, program: Program | undefined): Promise<BlogEvent> {
    const sent = ingest(await relays.publish(event, program));
    if (!sent) throw new Error("The relays gave back something that is not a chirp.");
    return sent;
  }

  /** The user's newest event of a kind they have one of (their card, the
   *  people they follow…), taken in first: it may be another client's, or
   *  one this desktop has not heard yet, and a change must start from it. No
   *  answer from the relays is an error: a list published over one they did
   *  not mention would replace it. */
  async function newestOwn(kind: number): Promise<NostrNote | null> {
    let newest: NostrNote | null = null;
    const filter = { kinds: [kind], authors: [me.pubkey], limit: 1 };
    for (const note of await relays.query([filter], true))
      if (!newest || note.createdAt > newest.createdAt) newest = note;
    if (newest) ingest(newest);
    return newest;
  }

  /** Publishes in place of `had`: strictly later, or a relay keeps the old one. */
  function replace(
    had: NostrNote | null,
    event: NostrEvent,
    program: Program | undefined,
  ): Promise<NostrNote> {
    const seconds = Math.max(Math.floor(deps.realNow() / 1000), (had?.createdAt ?? 0) + 1);
    return relays.publish({ ...event, createdAt: seconds }, program);
  }

  /** Puts `value` on one of the user's lists (kind 3, 10000, 10003) or takes
   *  it off, and publishes the list. It starts from the newest the relays
   *  have, so what another client put there (petnames, muted words, a
   *  private part) stays; from `local` only when that is newer (`localAt`). */
  async function changeList(
    kind: number,
    tag: "p" | "e",
    value: string,
    on: boolean,
    localAt: () => number,
    local: () => readonly string[],
    program: Program | undefined,
  ): Promise<void> {
    const had = await newestOwn(kind);
    const current = had && had.createdAt * 1000 >= localAt();
    const before = current
      ? had.tags
      : [...(had?.tags ?? []).filter((t) => t[0] !== tag), ...local().map((v) => [tag, v])];
    const others = before.filter((t) => t[0] !== tag || t[1] !== value);
    const tags = on ? [...others, [tag, value]] : others;
    ingest(await replace(had, { kind, content: had?.content ?? "", tags }, program));
  }

  /** Everyone `text` names, less the user. */
  function namedIn(text: string): string[] {
    return parseMentions(text)
      .map(findName)
      .filter((pk) => pk && pk !== me.pubkey);
  }

  function withMember(list: readonly ListMember[], pubkey: string, on: boolean): ListMember[] {
    const others = list.filter((m) => m.pubkey !== pubkey);
    return on ? [...others, remembered(pubkey)] : others;
  }

  const has = (list: readonly ListMember[], pubkey: string) =>
    list.some((m) => m.pubkey === pubkey);

  async function saveAuthorLists(next: readonly AuthorList[]): Promise<void> {
    authorLists = next;
    changed({ lists: true, notes: true });
    await storage.saveList("lists", next);
  }

  /** What was made to show for a picture, a hash or an address. */
  const shown = new Map<string, string>();
  /** Pictures asked for (once each: a dead server is not asked again). */
  const loading = new Set<string>();
  async function show(key: string, make: () => Promise<string>): Promise<string> {
    const had = shown.get(key);
    if (had !== undefined) return had;
    const url = await make();
    // Read again: another caller may have made it while this one waited.
    const made = shown.get(key);
    if (made !== undefined || isStopped()) {
      if (made !== url) deps.release(url);
      return made ?? "";
    }
    shown.set(key, url);
    return url;
  }

  async function sourceOf(hash: string, url: string): Promise<string> {
    const kept = await storage.media(hash);
    if (kept) return show(hash, () => deps.display({ bytes: kept.blob, mime: kept.mime }));
    if (/^https?:\/\//i.test(url)) return show(url, () => deps.display(url));
    return "";
  }

  // ---- starting ---------------------------------------------------------

  /** Listens to the people followed; called again when that list changes. */
  async function followFollows(): Promise<void> {
    if (!subscriptions.length) return;
    const run = ++followRun;
    followed?.cancel();
    followed = null;
    const authors = follows.map((f) => f.pubkey);
    if (!authors.length) return;
    const next = await relays.subscribe(
      [
        {
          authors,
          kinds: [NIP.TEXT, NIP.REPOST, NIP.REACTION, NIP.METADATA, NIP.DELETE],
          limit: 300,
        },
      ],
      ingest,
    );
    if (isStopped() || run !== followRun) next.cancel();
    else followed = next;
  }

  async function connect(): Promise<void> {
    const mine = await relays.subscribe(
      [
        {
          authors: [me.pubkey],
          kinds: [
            NIP.TEXT,
            NIP.REPOST,
            NIP.REACTION,
            NIP.METADATA,
            NIP.CONTACTS,
            NIP.DELETE,
            NIP.BOOKMARK_LIST,
            NIP.MUTE_LIST,
          ],
          limit: 200,
        },
        { taggedPubkeys: [me.pubkey], kinds: [NIP.TEXT, NIP.REPOST, NIP.REACTION], limit: 100 },
      ],
      ingest,
    );
    if (isStopped()) {
      mine.cancel();
      return;
    }
    subscriptions.push(mine);
    await followFollows();
    let left = NETWORK_SAMPLE_CAP;
    const sample = await relays.subscribe([{ kinds: [NIP.TEXT], limit: left }], (note) => {
      const friend = note.pubkey === me.pubkey || has(follows, note.pubkey);
      if (!friend && left <= 0) return;
      if (ingest(note) && !friend) left--;
    });
    const dms = await relays.watchMessages((from) => {
      if (!isBlocked(from)) changed({ messages: true });
    });
    if (isStopped()) {
      sample.cancel();
      dms.cancel();
      return;
    }
    subscriptions.push(sample, dms);
  }

  async function start(): Promise<void> {
    const id = await deps.identity();
    me = { pubkey: id.pubkey, screenName: id.screenName };
    for (const profile of await storage.profiles()) profiles.set(profile.author, profile);
    [follows, blocks, mutes, authorLists, bookmarkIds] = await Promise.all([
      storage.people("follows"),
      storage.people("blocks"),
      storage.people("mutes"),
      storage.lists(),
      storage.bookmarks(),
    ]);
    [lastRead, contactsAt, bookmarksAt, mutesAt] = await Promise.all([
      storage.meta("notifLastRead"),
      storage.meta("contactsAt"),
      storage.meta("bookmarksAt"),
      storage.meta("mutesAt"),
    ]);
    // A list that is empty here may be one that could not be read: the
    // relays' own is taken again.
    if (!follows.length) contactsAt = 0;
    if (!mutes.length) mutesAt = 0;
    if (!bookmarkIds.length) bookmarksAt = 0;
    lastRead = Math.min(lastRead, deps.realNow() + CLOCK_SKEW_MS);
    for (const event of await storage.seen(HYDRATE_LIMIT))
      if (!isBlocked(event.author)) learn(event);
    // The user's own notes always load, however many newer ones there are.
    for (const event of await storage.mine()) learn(event);
    changed({ notes: true, counts: true, people: true, lists: true });
    background(connect(), "reaching the relays");
  }

  function mentions() {
    return mentionsOf(known.values(), { pubkey: me.pubkey, name: me.screenName }).filter(
      (m) => !hidden(m.event.author),
    );
  }

  return {
    start() {
      return (starting ??= start());
    },
    busy: () => running > 0 || queued !== null,
    stop() {
      if (stopped) return;
      flush();
      stopped = true;
      for (const s of subscriptions) s.cancel();
      subscriptions = [];
      followed?.cancel();
      for (const url of shown.values()) deps.release(url);
      shown.clear();
      handlers.clear();
    },
    onChange(handler) {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    me: () => author(me.pubkey),
    feed: feedOf,
    load,
    note: (id) => noteOf(known.get(id)),
    counts: (ids) =>
      ids.map((id) => ({
        id,
        replies: replies.get(id)?.size ?? 0,
        reposts: reposts.get(id)?.size ?? 0,
        likes: likes.get(id)?.size ?? 0,
        liked: likes.get(id)?.has(me.pubkey) ?? false,
        bookmarked: bookmarkIds.includes(id),
      })),
    mentions: () =>
      mentions()
        .slice(0, FEED_LIMIT)
        .map((m) => ({
          id: m.id,
          kind: m.kind,
          by: author(m.event.author),
          at: at(m.event.ts),
          text: m.event.text ?? m.event.comment ?? "",
          noteId: m.noteId,
          unread: m.event.ts > lastRead,
        })),
    unread: () => mentions().filter((m) => m.event.ts > lastRead).length,
    async markMentionsRead() {
      const newest = Math.min(mentions()[0]?.event.ts ?? 0, deps.realNow() + CLOCK_SKEW_MS);
      if (newest <= lastRead) return;
      lastRead = newest;
      changed({ notes: true });
      await storage.setMeta("notifLastRead", newest);
    },
    profile(pubkey) {
      const p = profiles.get(pubkey);
      if (!p) {
        wanted.add(pubkey);
        if (!asked.has(pubkey)) changed({});
      }
      return {
        ...author(pubkey),
        bio: p?.bio ?? "",
        links: [...(p?.links ?? [])],
        nip05: p?.nip05 ?? "",
        mine: pubkey === me.pubkey,
        following: has(follows, pubkey),
        muted: has(mutes, pubkey),
        blocked: has(blocks, pubkey),
      };
    },
    findName,
    names(prefix) {
      const start = spelled(prefix).toLowerCase();
      const out = new Map<string, string>();
      for (const p of people()) {
        const name = spelled(p.name);
        const key = name.toLowerCase();
        if (key && key.startsWith(start) && !out.has(key)) out.set(key, name);
        if (out.size === 6) break;
      }
      return [...out.values()];
    },
    async avatar(pubkey, size) {
      const profile = profiles.get(pubkey);
      const picture = profile?.picture ?? "";
      const hash = profile?.avatar?.hash ?? "";
      const ready = shown.get(picture) ?? shown.get(hash);
      if (ready) return ready;
      // The identicon now, and the picture once it is here: a slow or dead
      // server must not leave a row without a face.
      const wants = hash || picture;
      if (wants && !loading.has(wants)) {
        loading.add(wants);
        background(
          sourceOf(wants, picture).then((url) => {
            if (url) changed({ people: true });
          }),
          "loading a picture",
        );
      }
      return deps.identicon(pubkey, size);
    },
    async attach(path) {
      const media = await deps.prepare(path);
      const size = media.w !== undefined && media.h !== undefined ? { w: media.w, h: media.h } : {};
      await storage.putMedia(media.hash, { blob: media.bytes, mime: media.mime, ...size });
      return mediaOf({ hash: media.hash, mime: media.mime, ...size });
    },
    mediaSource: (media) => sourceOf(media.hash, media.url),
    async post(text, media, program) {
      let attached: BlogMedia | undefined;
      if (media) {
        const kept = await storage.media(media.hash);
        const url = kept ? await relays.upload(kept.blob, kept.mime, program) : media.url;
        if (!url) throw new Error("That attachment is not here any more.");
        const size = media.width && media.height ? { w: media.width, h: media.height } : {};
        attached = { hash: media.hash, mime: media.mime, url, ...size };
      }
      const note = buildTextNote({
        text,
        mentions: namedIn(text),
        ...(attached ? { media: attached } : {}),
      });
      return (await send(note, program)).id;
    },
    async reply(id, text, program) {
      const parent = wantedNote(id);
      // Everyone in the thread hears it: who wrote the note, and who it named.
      const thread = (parent.tags ?? []).flatMap((t) => (t[0] === "p" && t[1] ? [t[1]] : []));
      const mentions = [parent.author, ...thread, ...namedIn(text)].filter(
        (pk) => pk !== me.pubkey,
      );
      const note = buildTextNote({
        text,
        replyTo: id,
        rootId: parent.rootId ?? id,
        mentions,
      });
      return (await send(note, program)).id;
    },
    async repost(id, comment, program) {
      return (await send(buildRepost(id, wantedNote(id).author, comment), program)).id;
    },
    async react(id, emoji, program) {
      if (emoji === "+" && likes.get(id)?.has(me.pubkey)) return;
      await send(buildReaction(id, wantedNote(id).author, emoji), program);
    },
    async deleteNote(id, program) {
      if (wantedNote(id).author !== me.pubkey) throw new Error("That chirp is not yours.");
      ingest(await relays.publish(buildDelete([id]), program));
    },
    async setBookmarked(id, on, program) {
      if (bookmarkIds.includes(id) === on) return;
      const local = () => bookmarkIds;
      await changeList(NIP.BOOKMARK_LIST, "e", id, on, () => bookmarksAt, local, program);
    },
    async setFollowing(pubkey, on, program) {
      if (!HEX64.test(pubkey) || pubkey === me.pubkey || has(follows, pubkey) === on) return;
      const local = () => follows.map((m) => m.pubkey);
      await changeList(NIP.CONTACTS, "p", pubkey, on, () => contactsAt, local, program);
    },
    async setMuted(pubkey, on, program) {
      if (!HEX64.test(pubkey) || pubkey === me.pubkey || has(mutes, pubkey) === on) return;
      const local = () => mutes.map((m) => m.pubkey);
      await changeList(NIP.MUTE_LIST, "p", pubkey, on, () => mutesAt, local, program);
    },
    async setBlocked(pubkey, on) {
      if (!HEX64.test(pubkey) || pubkey === me.pubkey || has(blocks, pubkey) === on) return;
      blocks = withMember(blocks, pubkey, on);
      const theirs = on ? [...known.values()].filter((e) => e.author === pubkey) : [];
      for (const event of theirs) drop(event);
      changed({ notes: true, counts: true, people: true });
      await storage.saveList("blocks", blocks);
      await storage.remove(theirs.map((e) => e.id));
    },
    lists: () =>
      authorLists.map((l) => ({
        id: l.id,
        name: l.name,
        members: l.members.map((m) => author(m.pubkey)),
      })),
    async createList(name) {
      let n = authorLists.length + 1;
      while (authorLists.some((l) => l.id === `l${String(n)}`)) n++;
      const id = `l${String(n)}`;
      await saveAuthorLists([
        ...authorLists,
        { id, name: listName(name) || "Untitled", members: [] },
      ]);
      return id;
    },
    async renameList(id, name) {
      const next = listName(name);
      if (!next) return;
      await saveAuthorLists(authorLists.map((l) => (l.id === id ? { ...l, name: next } : l)));
    },
    async deleteList(id) {
      await saveAuthorLists(authorLists.filter((l) => l.id !== id));
    },
    async setListed(id, pubkey, on) {
      if (!HEX64.test(pubkey)) return;
      await saveAuthorLists(
        authorLists.map((l) =>
          l.id === id ? { ...l, members: withMember(l.members, pubkey, on) } : l,
        ),
      );
    },
    async saveProfile(edit, program) {
      const newest = await newestOwn(NIP.METADATA);
      const had = profiles.get(me.pubkey);
      let picture = had?.picture;
      if (edit.picture === "") picture = undefined;
      else if (edit.picture !== undefined) {
        const media = await deps.prepare(edit.picture);
        if (mediaKind(media.mime) !== "image")
          throw new Error("This is not a picture Chirp can use.");
        picture = await relays.upload(media.bytes, media.mime, program);
      }
      const clean = sanitizeProfile({ name: edit.name, bio: edit.bio, links: [...edit.links] });
      const nip05 = edit.nip05.trim();
      const website = clean.links?.[0];
      const card = buildMetadata(
        {
          name: clean.name ?? "",
          bio: clean.bio ?? "",
          picture: picture ?? "",
          nip05,
          website: website ?? "",
        },
        had?.raw,
      );
      const note = await replace(newest, card, program);
      ingest(note);
      if (clean.name && clean.name !== me.screenName) {
        await deps.setScreenName(clean.name);
        me = { ...me, screenName: clean.name };
        changed({ people: true, notes: true });
      }
    },
    async saveRelays(urls, program) {
      await relays.setRelays(urls, program);
      await relays.publish(buildRelayList(urls), program);
    },
    async messages(pubkey, program) {
      return (await relays.messages(pubkey, program))
        .filter((m) => !isBlocked(m.from))
        .map((m) => ({
          id: m.id,
          from: author(m.from),
          to: author(m.to),
          at: at(m.ts),
          text: m.text,
        }));
    },
    async sendMessage(pubkey, text, program) {
      await relays.sendMessage(pubkey, text, program);
      changed({ messages: true });
    },
    async openLink(url) {
      const query = new Map(
        [...url.matchAll(/[?&](\w+)=([A-Za-z0-9]+)/g)].map((m) => [m[1] ?? "", m[2] ?? ""]),
      );
      const named = query.get("pk") ?? query.get("npub");
      const pubkey = named ? (deps.decode(named)?.pubkey ?? "") : "";
      if (/^chirp:dm\b/i.test(url)) return { kind: "messages", id: pubkey };
      const id = query.get("id") ?? query.get("note") ?? "";
      const target: NostrUri | null = named ? { pubkey } : deps.decode(id || url);
      // A note's bare id reads like a key: the link says which it is.
      const noteId = HEX64.test(id) ? id.toLowerCase() : target?.noteId;
      if (noteId && !named) {
        if (!known.has(noteId)) await load("replies", noteId);
        return known.has(noteId) ? { kind: "note", id: noteId } : { kind: "none", id: "" };
      }
      return target?.pubkey ? { kind: "profile", id: target.pubkey } : { kind: "none", id: "" };
    },
  };

  function listName(name: string): string {
    return name.trim().slice(0, LIST_NAME_MAX);
  }
}
