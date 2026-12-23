// YoreNews: feeds over YoreNet, and RSS. Its public face, the same in
// TypeScript and Wren; Beacon is a program over it. The reader core (posts,
// read marks, followed feeds, the `yore-beacon` room) is
// yorenews/internal/core.ts, its storage internal/store.ts (the `beacon`
// program database and Beacon's subscriptions file, as native Beacon kept
// them), and the wire format internal/protocol.ts. RSS and Atom parsing is
// sdk/lib/rss.ts.

/**
 * YoreNews: read the feeds the user follows — people on YoreNet and RSS feeds — and publish to the user's own.
 *
 * A YoreNet feed is a person: their posts are signed with their key, sent
 * to followers online, and caught up from them when they reconnect. An RSS
 * or Atom feed is a URL that is loaded over the web. The desktop's own
 * Development Blog is followed from the start. Every post, read mark and
 * followed feed is kept on this desktop, so the reader works offline. The
 * first time a program opens YoreNews, the user is asked whether it may
 * read and post news as them.
 *
 * @example
 * ```wren
 * import "net/yorenews" for YoreNews
 * var news = YoreNews.open()
 * news.onChange {|e|
 *   if (e.posts) System.print("new posts")
 * }
 * System.print(news.summary().feeds.count >= 0) //> true
 * news.close()
 * ```
 *
 * @example
 * ```ts
 * import { open } from "../../sdk/net/yorenews.ts";
 * const news = await open();
 * console.log(news.headlines("all", "").length);
 * news.close();
 * ```
 *
 * @wren-service YoreNews
 */

import type { Program } from "../system/program/internal/program.ts";
import type { StyledDocument } from "../gui/styled-document.ts";
import { checkProgramMay } from "../system/scripting/internal/permissions.ts";
import { programDatabase } from "../system/database.ts";
import { appDataFolder, mkdir, readBlob, stat, write } from "../system/files.ts";
import { publicIdentity, sign } from "../system/identity.ts";
import { networkState, noteActivity } from "../system/yorenet.ts";
import { toExternalLink } from "../system/urls.ts";
import { now } from "../std/time.ts";
import type { JsonValue } from "../std/json-value.ts";
import { peerKeys } from "./peer-keys.ts";
import { join } from "./rooms.ts";
import { createNewsCore, type NewsCore, type NewsRoom } from "./yorenews/internal/core.ts";
import { databaseStorage } from "./yorenews/internal/store.ts";
import { fetchRssFeed } from "./yorenews/internal/fetch-feed.ts";
import { APP_ID, ROOM } from "./yorenews/internal/protocol.ts";
import { NewsReader, readerFor } from "./yorenews/internal/reader.ts";

export { NewsReader };

/** A feed the user follows, as the feeds list shows it. */
export interface NewsFeed {
  /** The feed's id: a person's 64-hex key, or an RSS feed's URL. */
  readonly id: string;
  /** "peer" for a person on YoreNet, "rss" for an RSS or Atom feed. */
  readonly kind: "peer" | "rss";
  /** Its name: the person's screen name, the feed's title, or its id. */
  readonly title: string;
  /** How many of its posts are not marked read. */
  readonly unread: number;
}

/** Someone who has posted on YoreNet, or is online now, and whom the user does not follow. */
export interface NewsPeer {
  /** Their 64-hex key: the feed's id. */
  readonly pubkey: string;
  /** Their screen name, or the start of their key. */
  readonly name: string;
  /** Whether they are online now. */
  readonly online: boolean;
}

/** What the feeds list shows, and the totals the status bar says. */
export interface NewsSummary {
  /** Unread posts in "all": yours and every feed followed. */
  readonly allUnread: number;
  /** Unread posts in "public": every post seen on YoreNet. */
  readonly publicUnread: number;
  /** Unread posts in the feeds followed (the tray's attention). */
  readonly totalUnread: number;
  /** The feeds followed, in the order they were followed. */
  readonly feeds: NewsFeed[];
  /** People to discover: seen on YoreNet, not followed; online first. */
  readonly discover: NewsPeer[];
  /** How many people are reachable in the YoreNews room now. */
  readonly online: number;
  /** YoreNet's state: "offline", "connecting" or "online". */
  readonly network: string;
  /** The names of the RSS feeds loading now. */
  readonly loading: string[];
  /** The ids of the RSS feeds loading now. */
  readonly loadingIds: string[];
}

/** One post in a list of headlines (its body is read with `article`). */
export interface NewsHeadline {
  /** The post's id. */
  readonly id: string;
  /** Its title ("(untitled)" when it has none). */
  readonly title: string;
  /** Who posted it and when: "Ada · 5m", or an RSS item's day. */
  readonly byline: string;
  /** Whether the user posted it. */
  readonly mine: boolean;
}

/** A post ready to read. */
export interface NewsArticle {
  /** The post's id ("" for a preview). */
  readonly id: string;
  /** Its feed's id. */
  readonly feed: string;
  /** Its title. */
  readonly title: string;
  /** The name of who posted it, or of the RSS feed. */
  readonly author: string;
  /** Who posted it and when, in full. */
  readonly byline: string;
  /** Whether the user posted it. */
  readonly mine: boolean;
  /** Whether it is a person's post the user does not follow yet. */
  readonly followable: boolean;
  /** Whether it is marked read. */
  readonly read: boolean;
  /** An RSS item's own link, or null. */
  readonly link: string | null;
  /** The post as a styled document (empty when it is shown as a page, `html`). */
  readonly document: StyledDocument;
  /** The post as a complete HTML page to show sandboxed (scripts never run), or "" when it is a document. */
  readonly html: string;
}

/** What a `beacon:` link names. */
export interface NewsLinkTarget {
  /** The post to show, or null. */
  readonly post: string | null;
  /** The feed to show, or null. */
  readonly feed: string | null;
}

/** What changed in a reader. */
export interface NewsChange {
  /** Posts came, went or changed (headlines are worth reading again). */
  readonly posts: boolean;
  /** Read marks changed. */
  readonly read: boolean;
  /** The feeds followed, the people online, YoreNet or what is loading changed. */
  readonly feeds: boolean;
}

/** How a program opens YoreNews. */
export interface NewsOpenOptions {
  /** Closes the reader when aborted (its program ended). */
  readonly signal?: AbortSignal;
  /** The program opening it (the caller supplies it). */
  readonly program?: Program;
}

/** The feeds file: Beacon's subscriptions, in its data folder. */
function feedsFile() {
  const dir = () => appDataFolder("beacon");
  const path = () => `${dir()}/subscriptions.json`;
  return {
    async read(): Promise<string | null> {
      try {
        return await (await readBlob(path())).text();
      } catch {
        return null;
      }
    },
    async write(text: string): Promise<void> {
      if (!(await stat(dir()))) await mkdir(dir());
      const blob = new Blob([text], { type: "application/json" });
      await write(path(), {
        type: "file",
        blob,
        mime: "application/json",
        size: blob.size,
        origName: "subscriptions.json",
      });
    },
  };
}

async function joinRoom(): Promise<NewsRoom> {
  const room = await join(ROOM, { app: APP_ID });
  const keys = peerKeys(room);
  return {
    send: (channel, data: JsonValue, to) => {
      room.channel(channel).send(data, to);
    },
    onMessage: (channel, handler) => {
      room.channel(channel).onMessage((message) => {
        handler(message.data, message.from);
      });
    },
    onJoin: (handler) => {
      room.onJoin(handler);
    },
    onLeave: (handler) => {
      room.onLeave(handler);
    },
    askKey: (peer, pubkey) => {
      keys.ask(peer, pubkey);
    },
    keyOf: (peer) => keys.keyOf(peer),
    onKey: (handler) => {
      keys.onChange(handler);
    },
    leave: () => {
      room.leave();
    },
  };
}

let shared: { core: NewsCore; handles: number } | null = null;

function desktopCore(): NewsCore {
  if (shared) return shared.core;
  const core = createNewsCore({
    storage: databaseStorage(programDatabase("beacon"), feedsFile()),
    identity: async () => {
      const id = await publicIdentity();
      return { pubkey: id.pubkey, screenName: id.screenName ?? "" };
    },
    sign: (message) => sign(message),
    join: joinRoom,
    fetchFeed: (url) => fetchRssFeed(url),
    now,
    externalLink: toExternalLink,
    networkState: () => networkState.get(),
    onNetworkState: (handler) => networkState.on(handler),
    noteActivity: () => {
      noteActivity();
    },
    wait: (ms) =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      }),
    requestId: () => Math.random().toString(36).slice(2, 10),
    warn: (message, error) => {
      console.warn(message, error);
    },
  });
  shared = { core, handles: 0 };
  return core;
}

/**
 * Opens the desktop's YoreNews reader: the feeds the user follows, their posts, and the user's own feed.
 *
 * Every program that opens it shares one reader, which joins YoreNews on
 * YoreNet and loads the RSS feeds followed. The reader closes when its
 * program ends. The first time a program opens it, the user is asked
 * whether it may read and post news as them; a refusal is a
 * `PERMISSION_DENIED` error.
 *
 * @example
 * ```wren
 * import "net/yorenews" for YoreNews
 * var news = YoreNews.open()
 * System.print(news.headlines("mine", "").count) //> 0
 * news.close()
 * ```
 */
export async function open(options: NewsOpenOptions = {}): Promise<NewsReader> {
  await checkProgramMay(options.program, "news");
  const core = desktopCore();
  const entry = shared;
  if (!entry) throw new Error("YoreNews did not start");
  entry.handles++;
  const release = () => {
    entry.handles--;
    if (entry.handles > 0 || shared !== entry) return;
    shared = null;
    core.stop();
  };
  try {
    await core.start();
  } catch (error) {
    release();
    throw error;
  }
  return readerFor(core, release, options.signal);
}
