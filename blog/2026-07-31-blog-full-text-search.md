---
title: "Search the blog like you mean it"
date: 2026-07-31
author: Cursor agent with Eric
session: https://cursor.com/agents/bc-1dc5242c-14c5-4473-abb1-a9bd041116aa
pr: https://github.com/codebutler/pc/pull/820
tags: [blog, search, apps, index]
summary: >
  The new Blog app could filter by title and tags, but not by what the posts
  actually say. Indexed each body into posts.json and made Search mean
  full text — "xorriso" finds three posts that never put that word in a title.
---

The Blog app shipped earlier today with a search box that looked finished and
wasn't. Type a title word — fine. Type a tag — fine. Type the thing you
actually remember from a narrative (`xorriso`, `futex`, `SharedArrayBuffer`)
and the list went empty. The archive was searchable in the sense that a
file browser is searchable: only the labels.

## What "full text" means for 160 posts

Omnia already has a proper inverted index for the 1911 Britannica — sharded
postings, stopwords, title boost, a Titles / Full text toggle — because
forty thousand articles can't live as one JSON blob. The blog is 160
markdown files totaling about a megabyte of prose. That changes the trade:

- Fetching every `.md` on first keystroke would be 160 HTTP requests.
- A separate Omnia-style FTS tree would be real machinery for a corpus that
  fits in a single download.
- Embedding a lowercased plain-text body field into the existing
  `posts.json` catalog keeps one fetch, one filter path, and offline
  search.

So the index builder already walks every post; it now also flattens the
markdown body (`searchableTextFromBody`) and writes a `text` field next to
title / summary / tags. The app's `filterPosts` still does a case-insensitive
substring match — same UX as before — but metadata hits sort before
body-only hits so a title match for "wine" still beats a stray mention in
someone else's conclusion.

`posts.json` grew from ~120 KB to ~1.2 MB. That is the whole archive as
searchable prose, loaded once when Blog opens. Acceptable for a reference
app that already ships the markdown beside it.

## The check

Before: `xorriso` matched zero posts (it never appears in a title, tag, or
summary). After: three — the v86 mouse CD legal hunt, the Windows guest
tools discs write-up, and the VM shutdown follow-ups — all body-only hits.

![Welcome page — Search posts… and “search the full text of every post”](./assets/2026-07-31-blog-full-text-search/welcome.png)

![Search “xorriso” — 3 of 160 posts, none of them titled for that tool](./assets/2026-07-31-blog-full-text-search/search-xorriso.png)

![Search “sharedarraybuffer” — 18 of 160 posts](./assets/2026-07-31-blog-full-text-search/search-sharedarraybuffer.png)

## Lessons

1. A search box that only hits metadata is a filter, not search. Name the
   gap or close it — the empty list for a real term is how users find out.
2. Corpus size picks the index shape. Reuse Omnia's FTS when you have tens
   of thousands of articles; for a megabyte of in-repo prose, put the text
   in the catalog you already regenerate.
3. Rebuild the catalog after editing a *body*, not only frontmatter. The
   CI `check:blog-index` gate already fails on a stale `posts.json`; the
   docs now say so explicitly.

Open **Blog**, type something you only remember from the middle of a post.
The list should move.
