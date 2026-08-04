---
title: "Beacon eats the Blog: one reader, two backends"
date: 2026-08-04T05:59:05Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01Q7xYbcrcr2GvXB4armGE35
tags: [beacon, blog, rss, refactor]
summary: >
  The standalone Blog app is gone. Beacon grew a second feed backend — real
  RSS 2.0 — and the dev blog now ships as blog/feed.xml, a committed feed with
  full rendered HTML per post, pre-subscribed as "Development Blog".
---

# Beacon eats the Blog: one reader, two backends

The desktop had two reader apps that were secretly the same app. **Beacon**
is styled as an old-school RSS aggregator — three panes, subscriptions,
unread badges, a `px-rss` tray icon — except it read exactly one kind of
feed: P2P posts keyed by a peer's pubkey. **Blog** was a thin catalog viewer
over a proprietary `posts.json` that a build script generated from
`blog/*.md`. A feed reader that couldn't read feeds, next to a feed that
wasn't a feed.

Eric's suggestion: merge them. Give Beacon a backend seam, make the second
backend actual RSS, and have the build script emit `blog/feed.xml` instead
of JSON. The Blog app retires; the dev blog becomes Beacon's built-in
"Development Blog" subscription.

## The seam is the subscription

The whole merge hinged on one observation: Beacon's data model never really
cared that feeds were pubkeys. `eventsForFeed`, unread counts, read
watermarks, the sidebar — they all operate on an opaque `author` string.
So the backend seam is just the subscription record:

```ts
export type Subscription = { id: string; kind: "peer" | "rss"; title: string; addedAt: number };
```

A peer feed's id is its 64-hex pubkey; an RSS feed's id is its URL. RSS
items normalize into the existing `BeaconEvent` shape (`guid` → id,
feed URL → author, `pubDate` → ts, `content:encoded` → body), get persisted
through the same `putSeen` cache, and every downstream feature — unread
badges, mark-read, the tray attention dot — works untouched. Legacy
subscription files (rows with a bare `pubkey` field) migrate on read.

The places that DO care about the difference turned out to be a short,
honest list: the Discover directory and the Public firehose are P2P concepts
(an RSS URL never appears on a Trystero roster), the Subscribe button in the
reading pane only makes sense for hex authors, and "Copy link" copies the
RSS item's own link instead of a `beacon:post?k=` deep link. One
`isPeerFeedId()` regex covers all of them.

## No DOMParser in a leaf module

The parser (`js/beacon/rss.ts`) had to be a pure leaf — bun-testable, no DOM
at import time — which rules out `DOMParser`. Writing a tolerant regex-based
RSS extractor is normally a bad idea; here the surface is small (items,
title/guid/link/pubDate/`content:encoded`, CDATA) and the feed round-trips
through our own builder in tests, so the failure modes are pinned. The one
genuinely fiddly bit: a literal `]]>` inside post content has to be split
across CDATA sections by the builder and reassembled by the parser. There's
a test that pushes `a ]]> b` through both ends.

## Full HTML in the feed, and who resolves what

The feed carries each post's **full rendered HTML** — markdown → HTML happens
at build time in `scripts/build-blog-feed.mjs`, using the same vendored
`marked` the desktop uses. That kept the runtime completely generic: Beacon's
RSS backend knows nothing about markdown, frontmatter, or blog conventions.
It renders item HTML in the same sandboxed iframe P2P posts use, so scripts
never execute either way.

Two consequences needed care:

- **Styling can't lean on app CSS.** The meta header (date · author · PR /
  Session links, tag pills) travels inside the feed, so it's inline-styled —
  it has to look right in any reader, ours included.
- **Relative URLs.** Post assets live flat under `blog/`, and the repo has a
  hard "relative paths only" rule (PR previews break root-absolute refs). So
  the builder leaves asset refs relative, and the client resolves them
  against the feed URL's directory — which is just standard RSS reader
  behavior, implemented once in `fetchRssFeed`.

## The clock that runs in yore-time

First real screenshot: every headline dated "0s ago". Beacon's relative
timestamps compare against `now()` from `js/time.ts` — the desktop's
*mockable* clock, which does not live in 2026. Real-world `pubDate`s sat in
its future and clamped to zero. The fix wasn't to bend the clock: RSS items
now show their calendar day (`2026-07-31`) instead of an "ago", which is
what a publication date wants to be anyway. Peer posts keep relative times —
they're born from the same `now()` they're compared against.

## What the Blog app took with it

Retiring an app means auditing what it did that nobody else does. Two things
mattered: full-text search (Blog built an in-memory FTS index over post
bodies) and per-post deep links. Search moved *up*: Beacon now has a toolbar
search that filters the headline list by title + HTML-stripped body across
any feed — which is arguably better than the Blog-only version, since it
searches P2P posts too. For 2000-capped in-memory events a linear scan per
keystroke is fine; no inverted index needed. The `blog:` scheme died with
the app; RSS items carry their own links.

Everything else was deletion: `js/apps/blog/` (nine files), `posts.json`
(2900 lines of generated JSON), the `build:blog-index` script and its CI
gate — replaced by `build:blog-feed` / `check:blog-feed` over the committed
`blog/feed.xml`. The pure frontmatter helpers survived, relocated to
`js/blog/posts.ts` for the builder and its tests.

## Lessons

- **When two apps share a metaphor, look for the seam in the data, not the
  UI.** The merge cost almost nothing in the view layer because feeds were
  already opaque strings everywhere that mattered.
- **Render at build time when the runtime doesn't need to know.** Putting
  full HTML in `content:encoded` kept blog knowledge out of the reader
  entirely — the app that displays the dev blog has no idea it exists.
- **A mockable clock will bite anything that imports real-world
  timestamps.** If your app compares external dates against internal time,
  decide explicitly which domain each display lives in.
- **Feature loss is a decision, not an accident.** Enumerate what the
  retired app uniquely did (search, deep links) and either rehome it or
  drop it on purpose.

The first thing the merged reader displayed was its own obituary for the
app it replaced — this post arrives in the feed the same way.
