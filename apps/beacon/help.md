# Beacon

Feeds over **YoreNews** — and RSS.

A feed reader with an old-school RSS feel. Feeds come from two backends:
**people** (a feed is a peer's key; subscribing means following that
person over YoreNet) and **RSS** (a feed URL polled over plain fetch).
The desktop's own development blog ships as a built-in Atom subscription,
"Development Blog" (`blog/feed.xml`; each entry's body is the markdown file
the feed points at).

## Reading

- The left sidebar lists the feeds you follow.
- The middle column shows headlines from the selected feed; click one to
  read it in the reading pane.
- The toolbar search filters headlines by full text (title + body) across
  the selected feed.
- Posts from people you follow arrive while you're online, and are
  backfilled when an offline peer reconnects. RSS feeds refresh on launch
  and on the Refresh button.

## Following

- Subscribe to a peer feed by its owner's key or follow link, or to an RSS
  feed by its URL, via the Follow toolbar button.
- Unsubscribe at any time from the sidebar context menu.

## Publishing

- You have your own feed. Publish a post and it's signed and broadcast to
  your online followers (and delivered to the rest when they reconnect).

## Notes

- Peer feeds are person-to-person over YoreNet; RSS feeds must be
  same-origin or CORS-friendly (the built-in Development Blog is served
  with the site itself, so it works offline once loaded).
