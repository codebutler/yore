// import "net/yorenews" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// YoreNews: read the feeds the user follows — people on YoreNet and RSS feeds
// — and publish to the user's own.
class YoreNews {
  // Opens the desktop's YoreNews reader: the feeds the user follows, their
  // posts, and the user's own feed.
  static open() as NewsReader
}

// The desktop's YoreNews: the feeds the user follows (people on YoreNet and
// RSS feeds), their posts and read marks, and the user's own feed.
class NewsReader {
  // What the feeds list shows: each followed feed with its unread count, the
  // people to discover, and the totals.
  summary() as NewsSummary

  // The posts in `feed` whose title or text has every word of `query` in it,
  // newest first.
  headlines(feed as String, query as String) as List(of NewsHeadline)

  // The ids of the posts in `feed` not yet marked read.
  unreadIn(feed as String) as List(of String)

  // The post `id` ready to read (a styled document, or a sandboxed page for
  // HTML), or null when it is not known.
  article(id as String) as NewsArticle or Null

  // A draft post as it will read once published: its body is Markdown.
  preview(title as String, body as String) as NewsArticle

  // Why `target` cannot be followed ("That's your own feed."), or null when
  // it can: a person's key, a Beacon follow link, or an RSS URL.
  followProblem(target as String) as String or Null

  // Follows a person (by key or follow link) or an RSS feed (by URL),
  // returning the feed's id.
  follow(target as String) as String

  // Stops following the feed `id`.
  unfollow(id as String)

  // Whether the user follows the feed `id`.
  isFollowing(id as String) as Bool

  // Marks the post `id` read, or unread again.
  markRead(id as String, read as Bool)

  // Marks every post in `feed` read.
  markFeedRead(feed as String)

  // Publishes a post to the user's own feed, signed as the user, and returns
  // its id.
  publish(title as String, body as String) as String

  // Deletes one of the user's own posts from this desktop (followers who
  // received it keep their copy).
  deletePost(id as String)

  // Catches up from every followed person online and reloads every RSS feed,
  // returning how many posts came in.
  refresh() as Num

  // A link to the post `id` to share: a Beacon link for a YoreNet post, the
  // item's own link for an RSS post.
  postLink(id as String) as String

  // A link that follows the user's own feed.
  feedLink() as String

  // The feed that opening a `beacon:` link would start to follow, or null
  // when it follows none (the user's own, one followed already, a post that
  // is here).
  linkFollows(url as String) as String or Null

  // What a `beacon:` link names: `beacon:post?k=…&id=…` (a post, caught up
  // from its author when it is not here yet) or `beacon:follow?k=…` (a feed,
  // followed).
  openLink(url as String) as NewsLinkTarget

  // Lets go of the reader (it closes by itself when its program ends).
  close()

  // Runs `handler` whenever the posts, the read marks or the feeds change.
  onChange(fn as Fn(NewsChange))
}

// What the feeds list shows, and the totals the status bar says.
class NewsSummary {
  // Unread posts in "all": yours and every feed followed.
  allUnread as Num

  // Unread posts in "public": every post seen on YoreNet.
  publicUnread as Num

  // Unread posts in the feeds followed (the tray's attention).
  totalUnread as Num

  // The feeds followed, in the order they were followed.
  feeds as List(of NewsFeed)

  // People to discover: seen on YoreNet, not followed; online first.
  discover as List(of NewsPeer)

  // How many people are reachable in the YoreNews room now.
  online as Num

  // YoreNet's state: "offline", "connecting" or "online".
  network as String

  // The names of the RSS feeds loading now.
  loading as List(of String)

  // The ids of the RSS feeds loading now.
  loadingIds as List(of String)
}

// One post in a list of headlines (its body is read with `article`).
class NewsHeadline {
  // The post's id.
  id as String

  // Its title ("(untitled)" when it has none).
  title as String

  // Who posted it and when: "Ada · 5m", or an RSS item's day.
  byline as String

  // Whether the user posted it.
  mine as Bool
}

// A post ready to read.
class NewsArticle {
  // The post's id ("" for a preview).
  id as String

  // Its feed's id.
  feed as String

  // Its title.
  title as String

  // The name of who posted it, or of the RSS feed.
  author as String

  // Who posted it and when, in full.
  byline as String

  // Whether the user posted it.
  mine as Bool

  // Whether it is a person's post the user does not follow yet.
  followable as Bool

  // Whether it is marked read.
  read as Bool

  // An RSS item's own link, or null.
  link as String or Null

  // The post as a styled document (empty when it is shown as a page, `html`).
  document as StyledDocument

  // The post as a complete HTML page to show sandboxed (scripts never run),
  // or "" when it is a document.
  html as String
}

// What a `beacon:` link names.
class NewsLinkTarget {
  // The post to show, or null.
  post as String or Null

  // The feed to show, or null.
  feed as String or Null
}

// What changed in a reader.
class NewsChange(of T as NewsReader) {
  // Posts came, went or changed (headlines are worth reading again).
  posts as Bool

  // Read marks changed.
  read as Bool

  // The feeds followed, the people online, YoreNet or what is loading
  // changed.
  feeds as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A feed the user follows, as the feeds list shows it.
class NewsFeed {
  // The feed's id: a person's 64-hex key, or an RSS feed's URL.
  id as String

  // "peer" for a person on YoreNet, "rss" for an RSS or Atom feed.
  kind as "peer" or "rss"

  // Its name: the person's screen name, the feed's title, or its id.
  title as String

  // How many of its posts are not marked read.
  unread as Num
}

// Someone who has posted on YoreNet, or is online now, and whom the user does
// not follow.
class NewsPeer {
  // Their 64-hex key: the feed's id.
  pubkey as String

  // Their screen name, or the start of their key.
  name as String

  // Whether they are online now.
  online as Bool
}
