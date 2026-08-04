# Beacon

Feeds over **YoreNews** — and RSS.

A feed reader with an old-school RSS feel. Feeds come from two backends:
**people** (a feed is a peer's key; subscribing means following that
person, peer-to-peer) and **RSS** (a feed URL polled over plain fetch).
The desktop's own development blog ships as a built-in RSS subscription,
"Development Blog".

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

- Peer feeds are person-to-person on the network; RSS feeds must be
  same-origin or CORS-friendly (the built-in Development Blog is served
  with the site itself, so it works offline once loaded).
