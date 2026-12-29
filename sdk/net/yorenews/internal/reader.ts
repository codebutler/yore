// A program's handle on the desktop's YoreNews reader (core.ts). The handle
// is what `YoreNews.open` gives a program; the core behind it is shared by
// every handle on the desktop and stops when the last one closes.

import type {
  NewsArticle,
  NewsChange,
  NewsHeadline,
  NewsLinkTarget,
  NewsSummary,
} from "../../yorenews.ts";
import type { NewsCore } from "./core.ts";

let makeReader: (core: NewsCore, release: () => void, signal?: AbortSignal) => NewsReader;

/** Makes a handle on `core`; `release` runs once, when it closes. */
export function readerFor(core: NewsCore, release: () => void, signal?: AbortSignal): NewsReader {
  return makeReader(core, release, signal);
}

/**
 * The desktop's YoreNews: the feeds the user follows (people on YoreNet and
 * RSS feeds), their posts and read marks, and the user's own feed.
 *
 * Posts arrive while the user is online and are caught up from a person
 * when they reconnect. Everything is kept on this desktop, so the reader
 * shows what it has offline. `onChange` says what changed; read the rest
 * with `summary`, `headlines`, `unreadIn` and `article`. A feed is named by
 * its id: a person's 64-hex key, an RSS feed's URL, or one of "all" (yours
 * and every feed you follow), "public" (every post seen on YoreNet) and
 * "mine".
 *
 * @example
 * ```wren
 * import "net/yorenews" for YoreNews
 * var news = YoreNews.open()
 * var id = news.publish("Hello", "My first post.")
 * System.print(news.article(id).title) //> Hello
 * news.close()
 * ```
 */
export class NewsReader {
  static {
    makeReader = (core, release, signal) => new NewsReader(core, release, signal);
  }

  readonly #core: NewsCore;
  readonly #release: () => void;
  readonly #off = new Set<() => void>();
  #closed = false;

  private constructor(core: NewsCore, release: () => void, signal?: AbortSignal) {
    this.#core = core;
    this.#release = release;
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

  /** What the feeds list shows: each followed feed with its unread count, the people to discover, and the totals. */
  summary(): NewsSummary {
    return this.#core.summary();
  }

  /**
   * The posts in `feed` whose title or text has every word of `query` in it, newest first.
   *
   * An empty query is every post in the feed. A headline carries no body:
   * read a post with `article`.
   */
  headlines(feed: string, query: string): NewsHeadline[] {
    return this.#core.headlines(feed, query);
  }

  /** The ids of the posts in `feed` not yet marked read. */
  unreadIn(feed: string): string[] {
    return this.#core.unreadIn(feed);
  }

  /** The post `id` ready to read (a styled document, or a sandboxed page for HTML), or null when it is not known. */
  article(id: string): NewsArticle | null {
    return this.#core.article(id);
  }

  /** A draft post as it will read once published: its body is Markdown. */
  preview(title: string, body: string): NewsArticle {
    return this.#core.preview(title, body);
  }

  /** Why `target` cannot be followed ("That's your own feed."), or null when it can: a person's key, a Beacon follow link, or an RSS URL. */
  followProblem(target: string): string | null {
    return this.#core.followProblem(target);
  }

  /**
   * Follows a person (by key or follow link) or an RSS feed (by URL), returning the feed's id.
   *
   * A person's posts are caught up from them while they are online; an
   * RSS feed is loaded before it returns. Fails with `followProblem`'s
   * reason when the target cannot be followed.
   */
  async follow(target: string): Promise<string> {
    return this.#core.follow(target);
  }

  /** Stops following the feed `id`. */
  async unfollow(id: string): Promise<void> {
    return this.#core.unfollow(id);
  }

  /** Whether the user follows the feed `id`. */
  isFollowing(id: string): boolean {
    return this.#core.isFollowing(id);
  }

  /** Marks the post `id` read, or unread again. */
  async markRead(id: string, read: boolean): Promise<void> {
    return this.#core.markRead(id, read);
  }

  /** Marks every post in `feed` read. */
  async markFeedRead(feed: string): Promise<void> {
    return this.#core.markFeedRead(feed);
  }

  /**
   * Publishes a post to the user's own feed, signed as the user, and returns its id.
   *
   * The body is Markdown. Followers online now receive it; the rest catch
   * up when they reconnect.
   */
  async publish(title: string, body: string): Promise<string> {
    return this.#core.publish(title, body);
  }

  /** Deletes one of the user's own posts from this desktop (followers who received it keep their copy). */
  async deletePost(id: string): Promise<void> {
    return this.#core.deletePost(id);
  }

  /** Catches up from every followed person online and reloads every RSS feed, returning how many posts came in. */
  async refresh(): Promise<number> {
    return this.#core.refresh();
  }

  /** A link to the post `id` to share: a Beacon link for a YoreNet post, the item's own link for an RSS post. */
  postLink(id: string): string {
    return this.#core.postLink(id);
  }

  /** A link that follows the user's own feed. */
  feedLink(): string {
    return this.#core.feedLink();
  }

  /**
   * The feed that opening a `beacon:` link would start to follow, or null when it follows none (the user's own, one followed already, a post that is here).
   *
   * @example
   * ```wren
   * import "net/yorenews" for YoreNews
   * var news = YoreNews.open()
   * System.print(news.linkFollows(news.feedLink()) == null) //> true
   * ```
   */
  linkFollows(url: string): string | null {
    return this.#core.linkFollows(url);
  }

  /**
   * What a `beacon:` link names: `beacon:post?k=…&id=…` (a post, caught up from its author when it is not here yet) or `beacon:follow?k=…` (a feed, followed).
   *
   * Following the link's author is part of opening it: ask first when `linkFollows` names one.
   */
  async openLink(url: string): Promise<NewsLinkTarget> {
    return this.#core.openLink(url);
  }

  /** Runs `handler` whenever the posts, the read marks or the feeds change. */
  onChange(handler: (change: NewsChange) => void): void {
    if (this.#closed) return;
    this.#off.add(this.#core.onChange(handler));
  }

  /** Lets go of the reader (it closes by itself when its program ends). */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const off of this.#off) off();
    this.#off.clear();
    this.#release();
  }
}
