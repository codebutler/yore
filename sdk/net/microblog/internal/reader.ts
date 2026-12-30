// A program's handle on the desktop's microblog (core.ts). The handle is what
// `Microblog.open` gives a program; the core behind it is shared by every
// handle on the desktop and stops when the last one closes. The handle knows
// its program, so what it publishes asks Nostr's permissions of that program.

import type { Program } from "../../../system/program/internal/program.ts";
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
import type { BlogCore } from "./core.ts";

interface ReaderOptions {
  readonly core: BlogCore;
  /** Runs once, when the handle closes. */
  readonly release: () => void;
  readonly program?: Program | undefined;
  readonly signal?: AbortSignal | undefined;
}

let makeReader: (options: ReaderOptions) => MicroblogReader;

/** Makes a program's handle on a core. */
export function readerFor(options: ReaderOptions): MicroblogReader {
  return makeReader(options);
}

/**
 * The desktop's microblog: the notes of the people the user follows, the
 * user's own, and what is about them.
 *
 * Notes arrive while it is open; what came before is kept on this desktop, so
 * it shows at once and offline. `onChange` says what changed; read the rest
 * with `feed`, `counts`, `mentions`, `profile` and `lists`. People are named
 * by their public key (64 hex digits), notes by their id. Every `at` is a
 * time on the desktop's clock, so an age is `Time.now() - at`.
 *
 * @example
 * ```wren
 * import "net/microblog" for Microblog
 * var blog = Microblog.open()
 * var id = blog.post("Hello #yore")
 * System.print(blog.note(id).text) //> Hello #yore
 * System.print(blog.feed("tag", "yore").count) //> 1
 * blog.close()
 * ```
 */
export class MicroblogReader {
  static {
    makeReader = (options) => new MicroblogReader(options);
  }

  readonly #core: BlogCore;
  readonly #release: () => void;
  readonly #program: Program | undefined;
  readonly #off = new Set<() => void>();
  /** Whether this program was let read private messages: only then is it told of new ones. */
  #readsMessages = false;
  #closed = false;

  private constructor({ core, release, program, signal }: ReaderOptions) {
    this.#core = core;
    this.#release = release;
    this.#program = program;
    if (signal?.aborted) this.close();
    else
      signal?.addEventListener(
        "abort",
        () => {
          this.close();
        },
        { once: true },
      );
  }

  /** The user, as other people see them. */
  me(): MicroblogAuthor {
    return this.#core.me();
  }

  /**
   * The posts in a feed, newest first (a thread's replies oldest first), 200 at most.
   *
   * `key` names whose or which: a public key for "author", a note's id for
   * "replies", a list's id for "list", a word for "tag", words to look for
   * for "search"; the other feeds need none.
   */
  feed(feed: MicroblogFeed, key = ""): MicroblogPost[] {
    return this.#core.feed(feed, key);
  }

  /**
   * Asks the relays for more of a feed than has arrived: someone's notes, a thread's replies, a tag, a search.
   *
   * What they have is in the feed when it returns. "home" and "network" ask
   * nothing: their notes arrive by themselves.
   */
  async load(feed: MicroblogFeed, key = ""): Promise<void> {
    return this.#core.load(feed, key);
  }

  /** The note `id`, or null when it is not here. */
  note(id: string): MicroblogNote | null {
    return this.#core.note(id);
  }

  /** How many replies, reposts and likes each note of `ids` has, and whether the user liked or bookmarked it. */
  counts(ids: readonly string[]): MicroblogCounts[] {
    return this.#core.counts(ids);
  }

  /** What is about the user, newest first: replies to, likes and reposts of their notes, and notes that name them. */
  mentions(): MicroblogMention[] {
    return this.#core.mentions();
  }

  /**
   * How many mentions are newer than the last one read.
   *
   * @wren-int
   */
  unread(): number {
    return this.#core.unread();
  }

  /** Marks every mention read. */
  async markMentionsRead(): Promise<void> {
    return this.#core.markMentionsRead();
  }

  /** Someone's card: their name, bio and links, and whether the user follows, mutes or blocks them. */
  profile(pubkey: string): MicroblogProfile {
    return this.#core.profile(pubkey);
  }

  /** The public key of whoever `name` (as a mention spells it, `@` or not) is, or "" when nobody known has it. */
  findName(name: string): string {
    return this.#core.findName(name);
  }

  /** Up to six names of people known that start with `prefix`, as a mention spells them. */
  names(prefix: string): string[] {
    return this.#core.names(prefix);
  }

  /**
   * Something an `Image` shows for a person, `size` pixels square: their picture, or their identicon while it loads and when they have none.
   *
   * When the picture arrives, `onChange` says `people` changed: ask again.
   */
  async avatar(pubkey: string, size: number): Promise<string> {
    return this.#core.avatar(pubkey, size);
  }

  /**
   * Gets the picture, video or sound at `path` ready to post, and returns it for `post`.
   *
   * A picture is made smaller when it is large. A video or sound over 8 MB,
   * or a file of another kind, is refused with the reason.
   */
  async attach(path: string): Promise<MicroblogMedia> {
    return this.#core.attach(path);
  }

  /** Something an `Image` or a player shows for a note's media, or "" when it cannot be had. */
  async mediaSource(media: MicroblogMedia): Promise<string> {
    return this.#core.mediaSource(media);
  }

  /**
   * Posts a note as the user, with `media` from `attach`, and returns its id.
   *
   * People the text names (`@ada`) are told, and its `#tags` are tagged.
   */
  async post(text: string, media: MicroblogMedia | null = null): Promise<string> {
    return this.#core.post(text, media, this.#program);
  }

  /** Answers the note `id` and returns the reply's id. */
  async reply(id: string, text: string): Promise<string> {
    return this.#core.reply(id, text, this.#program);
  }

  /** Reposts the note `id`, quoting it when there is a `comment`, and returns the repost's id. */
  async repost(id: string, comment = ""): Promise<string> {
    return this.#core.repost(id, comment, this.#program);
  }

  /** Likes the note `id` ("+"), or answers it with an emoji. */
  async react(id: string, emoji = "+"): Promise<void> {
    return this.#core.react(id, emoji, this.#program);
  }

  /** Asks the relays to delete one of the user's own notes (others may keep their copy). */
  async deleteNote(id: string): Promise<void> {
    return this.#core.deleteNote(id, this.#program);
  }

  /** Bookmarks the note `id`, or lets it go. */
  async setBookmarked(id: string, on: boolean): Promise<void> {
    return this.#core.setBookmarked(id, on, this.#program);
  }

  /** Follows someone, or stops. */
  async setFollowing(pubkey: string, on: boolean): Promise<void> {
    return this.#core.setFollowing(pubkey, on, this.#program);
  }

  /** Mutes someone (their notes leave every feed but their own), or stops. */
  async setMuted(pubkey: string, on: boolean): Promise<void> {
    return this.#core.setMuted(pubkey, on, this.#program);
  }

  /** Blocks someone (nothing of theirs is taken or shown), or stops. */
  async setBlocked(pubkey: string, on: boolean): Promise<void> {
    return this.#core.setBlocked(pubkey, on);
  }

  /** The user's own lists of people, each a feed ("list"). They stay on this desktop. */
  lists(): MicroblogList[] {
    return this.#core.lists();
  }

  /** Makes an empty list and returns its id. */
  async createList(name: string): Promise<string> {
    return this.#core.createList(name);
  }

  /** Renames a list. */
  async renameList(id: string, name: string): Promise<void> {
    return this.#core.renameList(id, name);
  }

  /** Deletes a list (nobody on it is unfollowed). */
  async deleteList(id: string): Promise<void> {
    return this.#core.deleteList(id);
  }

  /** Puts someone on a list, or takes them off. */
  async setListed(id: string, pubkey: string, on: boolean): Promise<void> {
    return this.#core.setListed(id, pubkey, on);
  }

  /** Publishes the user's own card; a new name is the desktop's screen name too. */
  async saveProfile(edit: MicroblogProfileEdit): Promise<void> {
    return this.#core.saveProfile(edit, this.#program);
  }

  /** Uses these relays from now on, and publishes the list so others know where to find the user. */
  async saveRelays(urls: readonly string[]): Promise<void> {
    return this.#core.saveRelays(urls, this.#program);
  }

  /** The private messages with someone (everyone's when `pubkey` is ""), newest first. */
  async messages(pubkey = ""): Promise<MicroblogMessage[]> {
    const messages = await this.#core.messages(pubkey, this.#program);
    this.#readsMessages = true;
    return messages;
  }

  /** Sends someone a private message. */
  async sendMessage(pubkey: string, text: string): Promise<void> {
    return this.#core.sendMessage(pubkey, text, this.#program);
  }

  /**
   * What a link names: `nostr:npub1…` or `nostr:note1…`, `chirp:note?id=…`, `chirp:user?pk=…` or `chirp:dm?pk=…`.
   *
   * A note that is not here yet is asked for first.
   */
  async openLink(url: string): Promise<MicroblogLinkTarget> {
    return this.#core.openLink(url);
  }

  /**
   * Runs `handler` whenever notes, counts, people, lists or messages change; changes that come together are told once.
   *
   * `messages` is told only to a program that has read the private messages.
   */
  onChange(handler: (change: MicroblogChange) => void): void {
    if (this.#closed) return;
    this.#off.add(
      this.#core.onChange((change) => {
        const heard = { ...change, messages: change.messages && this.#readsMessages };
        if (Object.values(heard).some(Boolean)) handler(heard);
      }),
    );
  }

  /** Lets go of the microblog (it closes by itself when its program ends). */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const off of this.#off) off();
    this.#off.clear();
    this.#release();
  }
}
