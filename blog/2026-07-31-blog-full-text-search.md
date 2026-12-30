---
title: "Search the blog like you mean it"
date: 2026-07-31T03:45:37Z
author: Cursor agent with Eric
session: https://cursor.com/agents/bc-1dc5242c-14c5-4473-abb1-a9bd041116aa
pr: https://github.com/codebutler/yore/pull/820
tags: [blog, search, apps, index, fts]
summary: >
  The new Blog app could filter by title and tags, but not by what the posts
  actually say. Hoisted Omnia's FTS primitives to js/fts.ts and, on open,
  Blog builds an in-memory inverted index over every post body.
---

The Blog app shipped earlier today with a search box that looked finished and
wasn't. Type a title word — fine. Type a tag — fine. Type the thing you
actually remember from a narrative (`xorriso`, `futex`, `SharedArrayBuffer`)
and the list went empty. The archive was searchable in the sense that a
file browser is searchable: only the labels.

## The wrong first cut

First draft stuffed a lowercased body string into `posts.json` and ran
`.includes()` over it. That finds things. It is not an index — it's a linear
scan of a megabyte of prose, baked into a committed catalog that grows every
time someone edits a post body.

Eric's notes, in order: do it at app start, not build time; and if it isn't
a proper index, use the one we already have.

## What we already had

Omnia's encyclopedia "Full text" mode (issue #287) ships a sharded inverted
index on the disc. The pure half — `tokenize`, `queryTerms`, `rankDocs`,
stopwords, title boost — lived under `js/omnia/fts.ts` even though nothing
about it is Omnia-specific. That module is now `js/fts.ts`. Omnia's disc
builder and query path import it from there; Blog does too.

## What Blog does on open

1. Load the thin metadata catalog (`posts.json`) — list paints immediately.
2. Status: `Indexing search… N posts`.
3. Fetch every `blog/*.md` body in parallel, flatten markdown, build an
   in-memory inverted index via `buildMemoryIndex` (title + summary + tags +
   author + slug + body).
4. Search uses `queryTerms` + `rankDocs` — AND-of-terms, TF sum, title hits
   boosted. Same semantics as Omnia's full-text mode; no disc shards,
   because ~160 posts fit in RAM.

Edit a post body, reload Blog — it's searchable. `build:blog-index` stays
frontmatter-only.

## The check

Before: `xorriso` matched zero posts. After: three body-only hits, ranked.

![Welcome page — Search posts… and “search the full text of every post”](./assets/2026-07-31-blog-full-text-search/welcome.png)

![Search “xorriso” — 3 of 160 posts, none of them titled for that tool](./assets/2026-07-31-blog-full-text-search/search-xorriso.png)

![Search “sharedarraybuffer” — 18 of 160 posts](./assets/2026-07-31-blog-full-text-search/search-sharedarraybuffer.png)

## Lessons

1. A search box that only hits metadata is a filter, not search.
2. If the repo already has tokenizer + ranking primitives, hoist them —
   don't grow a second search stack, and don't leave them under the first
   app that needed them.
3. Corpus size picks the storage shape. Omnia shards on disc for 40k
   articles; Blog builds the same index in memory at app start for 160.

Open **Blog**, type something you only remember from the middle of a post.
The list should move.
