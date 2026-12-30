// import "net/microblog" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record MicroblogProfileEdit {
  name as String
  bio as String
  links as List(of String)
  nip05 as String
  picture as String or Null
}

// The microblog: read the short notes of people the user follows on Nostr,
// and post, reply, repost and like as them.
class Microblog {
  // The longest note Chirp writes.
  static NOTE_LIMIT = 280

  // Opens the desktop's microblog.
  static open() as MicroblogReader
}

// The desktop's microblog: the notes of the people the user follows, the
// user's own, and what is about them.
class MicroblogReader {
  // The user, as other people see them.
  me() as MicroblogAuthor

  // The posts in a feed, newest first (a thread's replies oldest first), 200
  // at most.
  feed(feed as "home" or "network" or "author" or "replies" or "tag" or "list" or "bookmarks" or "search") as List(of MicroblogPost)

  // The posts in a feed, newest first (a thread's replies oldest first), 200
  // at most.
  feed(feed as "home" or "network" or "author" or "replies" or "tag" or "list" or "bookmarks" or "search", key as String) as List(of MicroblogPost)

  // Asks the relays for more of a feed than has arrived: someone's notes, a
  // thread's replies, a tag, a search.
  load(feed as "home" or "network" or "author" or "replies" or "tag" or "list" or "bookmarks" or "search")

  // Asks the relays for more of a feed than has arrived: someone's notes, a
  // thread's replies, a tag, a search.
  load(feed as "home" or "network" or "author" or "replies" or "tag" or "list" or "bookmarks" or "search", key as String)

  // The note `id`, or null when it is not here.
  note(id as String) as MicroblogNote or Null

  // How many replies, reposts and likes each note of `ids` has, and whether
  // the user liked or bookmarked it.
  counts(ids as List(of String)) as List(of MicroblogCounts)

  // What is about the user, newest first: replies to, likes and reposts of
  // their notes, and notes that name them.
  mentions() as List(of MicroblogMention)

  // How many mentions are newer than the last one read.
  unread() as Int

  // Marks every mention read.
  markMentionsRead()

  // Someone's card: their name, bio and links, and whether the user follows,
  // mutes or blocks them.
  profile(pubkey as String) as MicroblogProfile

  // The public key of whoever `name` (as a mention spells it, `@` or not) is,
  // or "" when nobody known has it.
  findName(name as String) as String

  // Up to six names of people known that start with `prefix`, as a mention
  // spells them.
  names(prefix as String) as List(of String)

  // Something an `Image` shows for a person, `size` pixels square: their
  // picture, or their identicon while it loads and when they have none.
  avatar(pubkey as String, size as Num) as String

  // Gets the picture, video or sound at `path` ready to post, and returns it
  // for `post`.
  attach(path as String) as MicroblogMedia

  // Something an `Image` or a player shows for a note's media, or "" when it
  // cannot be had.
  mediaSource(media as MicroblogMedia) as String

  // Posts a note as the user, with `media` from `attach`, and returns its id.
  post(text as String) as String

  // Posts a note as the user, with `media` from `attach`, and returns its id.
  post(text as String, media as MicroblogMedia) as String

  // Answers the note `id` and returns the reply's id.
  reply(id as String, text as String) as String

  // Reposts the note `id`, quoting it when there is a `comment`, and returns
  // the repost's id.
  repost(id as String) as String

  // Reposts the note `id`, quoting it when there is a `comment`, and returns
  // the repost's id.
  repost(id as String, comment as String) as String

  // Likes the note `id` ("+"), or answers it with an emoji.
  react(id as String)

  // Likes the note `id` ("+"), or answers it with an emoji.
  react(id as String, emoji as String)

  // Asks the relays to delete one of the user's own notes (others may keep
  // their copy).
  deleteNote(id as String)

  // Bookmarks the note `id`, or lets it go.
  setBookmarked(id as String, on as Bool)

  // Follows someone, or stops.
  setFollowing(pubkey as String, on as Bool)

  // Mutes someone (their notes leave every feed but their own), or stops.
  setMuted(pubkey as String, on as Bool)

  // Blocks someone (nothing of theirs is taken or shown), or stops.
  setBlocked(pubkey as String, on as Bool)

  // The user's own lists of people, each a feed ("list"). They stay on this
  // desktop.
  lists() as List(of MicroblogList)

  // Makes an empty list and returns its id.
  createList(name as String) as String

  // Renames a list.
  renameList(id as String, name as String)

  // Deletes a list (nobody on it is unfollowed).
  deleteList(id as String)

  // Puts someone on a list, or takes them off.
  setListed(id as String, pubkey as String, on as Bool)

  // Publishes the user's own card; a new name is the desktop's screen name
  // too.
  saveProfile(edit as MicroblogProfileEdit)

  // Uses these relays from now on, and publishes the list so others know
  // where to find the user.
  saveRelays(urls as List(of String))

  // The private messages with someone (everyone's when `pubkey` is ""),
  // newest first.
  messages() as List(of MicroblogMessage)

  // The private messages with someone (everyone's when `pubkey` is ""),
  // newest first.
  messages(pubkey as String) as List(of MicroblogMessage)

  // Sends someone a private message.
  sendMessage(pubkey as String, text as String)

  // What a link names: `nostr:npub1…` or `nostr:note1…`, `chirp:note?id=…`,
  // `chirp:user?pk=…` or `chirp:dm?pk=…`.
  openLink(url as String) as MicroblogLinkTarget

  // Lets go of the microblog (it closes by itself when its program ends).
  close()

  // Runs `handler` whenever notes, counts, people, lists or messages change;
  // changes that come together are told once.
  onChange(fn as Fn(MicroblogChange))
}

// Somebody who writes notes.
class MicroblogAuthor {
  // Their public key (64 hex digits).
  pubkey as String

  // Their name, or the start of their key when they have none.
  name as String

  // The start of their key: tells two people of one name apart.
  handle as String
}

// One row of a feed: a note, or somebody's repost of one.
class MicroblogPost {
  // The row's own id (the repost's, when it is one).
  id as String

  // When it was posted, on the desktop's clock.
  at as Num

  // The note, or null when a reposted note is not here.
  note as MicroblogNote or Null

  // Who reposted it, or null when it is the note itself.
  repostedBy as MicroblogAuthor or Null

  // What they said about it, "" for a plain repost.
  comment as String
}

// A note.
class MicroblogNote {
  // Its id.
  id as String

  // Who wrote it.
  author as MicroblogAuthor

  // When, on the desktop's clock (milliseconds since 1970).
  at as Num

  // What it says.
  text as String

  // The id of the note it answers, or "".
  replyTo as String

  // What it carries, or null.
  media as MicroblogMedia or Null

  // Whether the user wrote it.
  mine as Bool
}

// A note's numbers.
class MicroblogCounts {
  // The note's id.
  id as String

  // How many replies it has.
  replies as Int

  // How often it was reposted.
  reposts as Int

  // How many people like it.
  likes as Int

  // Whether the user likes it.
  liked as Bool

  // Whether the user bookmarked it.
  bookmarked as Bool
}

// Something about the user.
class MicroblogMention {
  // Its id.
  id as String

  // What happened: a reply, a like or a repost of a note of theirs, or a note
  // naming them.
  kind as "reply" or "like" or "repost" or "mention"

  // Who did it.
  by as MicroblogAuthor

  // When, on the desktop's clock.
  at as Num

  // What it says, or "".
  text as String

  // The note it is about: the user's own, or the one naming them.
  noteId as String

  // Whether it is newer than the last one read.
  unread as Bool
}

// Somebody's card.
class MicroblogProfile {
  // Their public key.
  pubkey as String

  // Their name, or the start of their key.
  name as String

  // The start of their key.
  handle as String

  // What they say about themselves.
  bio as String

  // Their web pages.
  links as List(of String)

  // Their NIP-05 address ("ada@example.com"), unchecked: `Nostr.verifyNip05`
  // checks it.
  nip05 as String

  // Whether it is the user.
  mine as Bool

  // Whether the user follows them.
  following as Bool

  // Whether the user muted them.
  muted as Bool

  // Whether the user blocked them.
  blocked as Bool
}

// A picture, video or sound on a note.
class MicroblogMedia {
  // What it is.
  kind as "image" or "video" or "audio"

  // Its content's SHA-256 (hex).
  hash as String

  // Its type ("image/jpeg").
  mime as String

  // Its width in pixels, 0 when unknown.
  width as Int

  // Its height in pixels, 0 when unknown.
  height as Int

  // Where it is on the web, or "" before it is posted.
  url as String
}

// A list of people the user reads together.
class MicroblogList {
  // Its id.
  id as String

  // Its name.
  name as String

  // Who is on it.
  members as List(of MicroblogAuthor)
}

// A private message.
class MicroblogMessage {
  // Its id.
  id as String

  // Who sent it.
  from as MicroblogAuthor

  // Who it is for.
  to as MicroblogAuthor

  // When, on the desktop's clock.
  at as Num

  // What it says.
  text as String
}

// What a link names.
class MicroblogLinkTarget {
  // A note, a person, messages with someone, or nothing known.
  kind as "note" or "profile" or "messages" or "none"

  // The note's id or the person's public key, or "".
  id as String
}

// What changed in the microblog.
class MicroblogChange(of T as MicroblogReader) {
  // Notes came or went: feeds and mentions are worth reading again.
  notes as Bool

  // Replies, reposts, likes or bookmarks changed.
  counts as Bool

  // Names, pictures, or who is followed, muted or blocked changed.
  people as Bool

  // The user's lists changed.
  lists as Bool

  // Private messages came.
  messages as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
