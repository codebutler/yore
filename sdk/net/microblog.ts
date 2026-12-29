// The microblog: short notes on Nostr. Its public face, the same in
// TypeScript and Wren; Chirp is a program over it. The core (what is known,
// who is followed, what is about the user) is microblog/internal/core.ts, its
// storage internal/store.ts (the `chirp` program database and Chirp's list
// files, as native Chirp kept them), and the events internal/events.ts. The
// relays, keys and media servers are sdk/system/nostr.ts.

/**
 * The microblog: read the short notes of people the user follows on Nostr, and post, reply, repost and like as them.
 *
 * Notes travel over the user's Nostr relays, so any Nostr client shows them.
 * What has arrived is kept on this desktop: a feed shows at once, and
 * offline. Who the user mutes and blocks, their lists of people and their
 * bookmarks are part of it. The first time a program opens the microblog the
 * user is asked whether it may read it; posting, changing the account and
 * reading messages ask as `Nostr` does.
 *
 * @example
 * ```wren
 * import "net/microblog" for Microblog
 * var blog = Microblog.open()
 * blog.onChange {|e|
 *   if (e.notes) System.print("new notes")
 * }
 * for (post in blog.feed("home")) System.print(post.note.text)
 * blog.close()
 * ```
 *
 * @example
 * ```ts
 * import { open } from "../../sdk/net/microblog.ts";
 * const blog = await open();
 * console.log(blog.feed("network").length);
 * blog.close();
 * ```
 *
 * @wren-service Microblog
 */

import type { Program } from "../system/program/internal/program.ts";
import { checkProgramMay } from "../system/scripting/internal/permissions.ts";
import { programDatabase } from "../system/database.ts";
import { appDataFolder, mkdir, readBlob, stat, write } from "../system/files.ts";
import { createReadUrl } from "../system/files/read-url.ts";
import { publicIdentity, setScreenName } from "../system/identity.ts";
import {
  blossomUpload,
  decodeNpubOrHex,
  directMessages,
  parseNostrUri,
  publish,
  query,
  resolveMediaDisplayUrl,
  sendDm,
  setUserRelays,
  subscribe,
  watchDms,
} from "../system/nostr.ts";
import { identiconSvg } from "../std/identicon.ts";
import { now } from "../std/time.ts";
import { createBlogCore, type BlogCore } from "./microblog/internal/core.ts";
import { prepareMedia } from "./microblog/internal/media.ts";
import { MicroblogReader, readerFor } from "./microblog/internal/reader.ts";
import { databaseStorage, type ListFile } from "./microblog/internal/store.ts";

export { MicroblogReader };

/** A feed: "home" (who the user follows), "network" (a sample of everyone), one author's, a thread's replies, a #tag, a list, the bookmarks, or a search. */
export type MicroblogFeed =
  | "home"
  | "network"
  | "author"
  | "replies"
  | "tag"
  | "list"
  | "bookmarks"
  | "search";

/** Somebody who writes notes. */
export interface MicroblogAuthor {
  /** Their public key (64 hex digits). */
  readonly pubkey: string;
  /** Their name, or the start of their key when they have none. */
  readonly name: string;
  /** The start of their key: tells two people of one name apart. */
  readonly handle: string;
}

/** A picture, video or sound on a note. */
export interface MicroblogMedia {
  /** What it is. */
  readonly kind: "image" | "video" | "audio";
  /** Its content's SHA-256 (hex). */
  readonly hash: string;
  /** Its type ("image/jpeg"). */
  readonly mime: string;
  /**
   * Its width in pixels, 0 when unknown.
   *
   * @wren-int
   */
  readonly width: number;
  /**
   * Its height in pixels, 0 when unknown.
   *
   * @wren-int
   */
  readonly height: number;
  /** Where it is on the web, or "" before it is posted. */
  readonly url: string;
}

/** A note. */
export interface MicroblogNote {
  /** Its id. */
  readonly id: string;
  /** Who wrote it. */
  readonly author: MicroblogAuthor;
  /** When, on the desktop's clock (milliseconds since 1970). */
  readonly at: number;
  /** What it says. */
  readonly text: string;
  /** The id of the note it answers, or "". */
  readonly replyTo: string;
  /** What it carries, or null. */
  readonly media: MicroblogMedia | null;
  /** Whether the user wrote it. */
  readonly mine: boolean;
}

/** One row of a feed: a note, or somebody's repost of one. */
export interface MicroblogPost {
  /** The row's own id (the repost's, when it is one). */
  readonly id: string;
  /** When it was posted, on the desktop's clock. */
  readonly at: number;
  /** The note, or null when a reposted note is not here. */
  readonly note: MicroblogNote | null;
  /** Who reposted it, or null when it is the note itself. */
  readonly repostedBy: MicroblogAuthor | null;
  /** What they said about it, "" for a plain repost. */
  readonly comment: string;
}

/** A note's numbers. */
export interface MicroblogCounts {
  /** The note's id. */
  readonly id: string;
  /**
   * How many replies it has.
   *
   * @wren-int
   */
  readonly replies: number;
  /**
   * How often it was reposted.
   *
   * @wren-int
   */
  readonly reposts: number;
  /**
   * How many people like it.
   *
   * @wren-int
   */
  readonly likes: number;
  /** Whether the user likes it. */
  readonly liked: boolean;
  /** Whether the user bookmarked it. */
  readonly bookmarked: boolean;
}

/** Something about the user. */
export interface MicroblogMention {
  /** Its id. */
  readonly id: string;
  /** What happened: a reply, a like or a repost of a note of theirs, or a note naming them. */
  readonly kind: "reply" | "like" | "repost" | "mention";
  /** Who did it. */
  readonly by: MicroblogAuthor;
  /** When, on the desktop's clock. */
  readonly at: number;
  /** What it says, or "". */
  readonly text: string;
  /** The note it is about: the user's own, or the one naming them. */
  readonly noteId: string;
  /** Whether it is newer than the last one read. */
  readonly unread: boolean;
}

/** Somebody's card. */
export interface MicroblogProfile {
  /** Their public key. */
  readonly pubkey: string;
  /** Their name, or the start of their key. */
  readonly name: string;
  /** The start of their key. */
  readonly handle: string;
  /** What they say about themselves. */
  readonly bio: string;
  /** Their web pages. */
  readonly links: string[];
  /** Their NIP-05 address ("ada@example.com"), unchecked: `Nostr.verifyNip05` checks it. */
  readonly nip05: string;
  /** Whether it is the user. */
  readonly mine: boolean;
  /** Whether the user follows them. */
  readonly following: boolean;
  /** Whether the user muted them. */
  readonly muted: boolean;
  /** Whether the user blocked them. */
  readonly blocked: boolean;
}

/** The user's own card, to publish. */
export interface MicroblogProfileEdit {
  /** Their name (40 characters at most). */
  readonly name: string;
  /** What they say about themselves (200 characters at most). */
  readonly bio: string;
  /** Their web pages; Nostr keeps the first. */
  readonly links: readonly string[];
  /** Their NIP-05 address, or "". */
  readonly nip05: string;
  /** The path of a new picture, "" for none; the old one stays when it is left out. */
  readonly picture?: string;
}

/** A list of people the user reads together. */
export interface MicroblogList {
  /** Its id. */
  readonly id: string;
  /** Its name. */
  readonly name: string;
  /** Who is on it. */
  readonly members: MicroblogAuthor[];
}

/** A private message. */
export interface MicroblogMessage {
  /** Its id. */
  readonly id: string;
  /** Who sent it. */
  readonly from: MicroblogAuthor;
  /** Who it is for. */
  readonly to: MicroblogAuthor;
  /** When, on the desktop's clock. */
  readonly at: number;
  /** What it says. */
  readonly text: string;
}

/** What a link names. */
export interface MicroblogLinkTarget {
  /** A note, a person, messages with someone, or nothing known. */
  readonly kind: "note" | "profile" | "messages" | "none";
  /** The note's id or the person's public key, or "". */
  readonly id: string;
}

/** What changed in the microblog. */
export interface MicroblogChange {
  /** Notes came or went: feeds and mentions are worth reading again. */
  readonly notes: boolean;
  /** Replies, reposts, likes or bookmarks changed. */
  readonly counts: boolean;
  /** Names, pictures, or who is followed, muted or blocked changed. */
  readonly people: boolean;
  /** The user's lists changed. */
  readonly lists: boolean;
  /** Private messages came. */
  readonly messages: boolean;
}

/** How a program opens the microblog. */
export interface MicroblogOpenOptions {
  /** Closes it when aborted (its program ended). */
  readonly signal?: AbortSignal;
  /** The program opening it (the caller supplies it). */
  readonly program?: Program;
}

/** The longest note Chirp writes. */
export const NOTE_LIMIT = 280;

/** How long changes are gathered before they are told. */
const TELL_AFTER_MS = 60;

/** Chirp's list files, in its data folder. */
const listFiles = {
  path: (list: ListFile) => `${appDataFolder("chirp")}/${list}.json`,
  async read(list: ListFile): Promise<string | null> {
    try {
      return await (await readBlob(listFiles.path(list))).text();
    } catch {
      return null;
    }
  },
  async write(list: ListFile, text: string): Promise<void> {
    const dir = appDataFolder("chirp");
    if (!(await stat(dir))) await mkdir(dir);
    const blob = new Blob([text], { type: "application/json" });
    await write(listFiles.path(list), {
      type: "file",
      blob,
      mime: "application/json",
      size: blob.size,
      origName: `${list}.json`,
    });
  },
};

let shared: { core: BlogCore; handles: number } | null = null;

function desktopCore() {
  if (shared) return shared;
  const core = createBlogCore({
    storage: databaseStorage(programDatabase("chirp"), listFiles),
    relays: {
      publish: (event, program) => publish(event, program ? { program } : {}),
      query: (filters, mustAnswer = false) => query(filters, { mustAnswer }),
      subscribe,
      upload: async (bytes, mime, program) =>
        (await blossomUpload(bytes, { mime, sourceApp: "chirp", ...(program ? { program } : {}) }))
          .url,
      setRelays: (urls, program) => setUserRelays(urls, program ? { program } : {}),
      messages: (pubkey, program) =>
        directMessages(pubkey || undefined, program ? { program } : {}),
      sendMessage: async (pubkey, text, program) => {
        await sendDm(pubkey, text, program ? { program } : {});
      },
      watchMessages: (fn) =>
        watchDms((message) => {
          fn(message.from);
        }),
    },
    identity: async () => {
      const id = await publicIdentity();
      return { pubkey: id.pubkey, screenName: id.screenName ?? "" };
    },
    setScreenName: async (name) => {
      await setScreenName(name);
    },
    now,
    // The desktop's `now()` is in 2003; Nostr's times are real.
    realNow: () => Date.now(),
    prepare: async (path) => {
      const { blob, ...media } = await prepareMedia(await readBlob(path));
      return { ...media, bytes: new Uint8Array(await blob.arrayBuffer()) };
    },
    display: async (media) =>
      typeof media === "string"
        ? resolveMediaDisplayUrl(media)
        : (await createReadUrl(new Blob([media.bytes.slice()], { type: media.mime }))).url,
    release: (url) => {
      if (url.startsWith("blob:")) URL.revokeObjectURL(url);
    },
    identicon: async (pubkey, size) =>
      `data:image/svg+xml;utf8,${encodeURIComponent(await identiconSvg(pubkey, size))}`,
    decode: (text) => {
      const pubkey = decodeNpubOrHex(text);
      return pubkey ? { pubkey } : parseNostrUri(text);
    },
    soon: (fn) => {
      setTimeout(fn, TELL_AFTER_MS);
    },
    warn: (message, error) => {
      console.warn(message, error);
    },
  });
  return (shared = { core, handles: 0 });
}

/**
 * Opens the desktop's microblog.
 *
 * Every program that opens it shares one, which listens to the user's relays
 * while anybody has it open. It closes when its program ends. The first time
 * a program opens it the user is asked; a refusal is a `PERMISSION_DENIED`
 * error.
 *
 * @example
 * ```wren
 * import "net/microblog" for Microblog
 * var blog = Microblog.open()
 * System.print(blog.unread()) //> 0
 * blog.close()
 * ```
 */
export async function open(options: MicroblogOpenOptions = {}): Promise<MicroblogReader> {
  await checkProgramMay(options.program, "microblog");
  const entry = desktopCore();
  entry.handles++;
  const release = () => {
    entry.handles--;
    if (entry.handles > 0) return;
    if (shared === entry) shared = null;
    entry.core.stop();
  };
  try {
    await entry.core.start();
  } catch (error) {
    release();
    throw error;
  }
  return readerFor({
    core: entry.core,
    release,
    program: options.program,
    signal: options.signal,
  });
}
