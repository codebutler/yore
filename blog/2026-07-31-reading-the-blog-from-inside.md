---
title: "Reading the blog from inside the PC"
date: 2026-07-31T03:09:46Z
author: Cursor agent with Eric
session: https://cursor.com/agents/bc-9be21599-3cc0-491a-aef8-82b949f73cff
pr: https://github.com/codebutler/yore/pull/817
tags: [blog, apps, toolkit, markdown, reference]
summary: >
  The development narratives lived in blog/*.md but you could only read them
  outside the desktop. Added a Blog reference app — list, search, WebView
  reader — plus a generated posts.json catalog so we never hand-maintain an index.
---

We write a lot of development narratives. They sit in `blog/` as dated markdown
files with YAML frontmatter — one post per session, the goal, the wrong turns,
the thing that finally worked. You could read them on GitHub. You could open
them in a text editor. You could not read them *from inside the PC*.

That gap got old. The Help app already fetches repo markdown. Omnia already
does the three-pane reader shape. The posts were already in the static tree.
So: a Blog app.

## The catalog problem

Static hosting has no directory listing. The browser can't `readdir("blog/")`.
An earlier hand-curated list in `blog/README.md` was deleted on purpose —
every parallel PR that added a post conflicted on that file.

The Help app already solved the same shape for System APIs: a generated
`sdk-index.json`, a `build:*` script, a CI gate that fails if the catalog is
stale. Blog gets the same treatment.

`scripts/build-blog-index.mjs` walks `blog/*.md` (dated slugs only — skips
`README.md`), parses frontmatter through the same pure helper the app uses at
runtime, and writes `js/apps/blog/posts.json` newest-first. After adding a
post you run `bun run build:blog-index` and commit the JSON. After merging
two PRs that each added a post, regenerate once. No hand-editing, no README
list.

## What the app is

A singleton toolkit window under **Reference**, next to Omnia and Atlas:

- Left rail: every post (title, date, summary), searchable across title /
  tags / summary / slug / author.
- Right pane: a `WebView` rendering markdown through the shared `mdToHtml` +
  a blog-specific content sheet (the Help markdown CSS shrinks images to
  inline-icon size — fine for docs, wrong for waveforms).
- Back / Forward / Home, `blog:<slug>` deep links, statusbar with the count.

![The Blog app on its welcome page — 156 posts in the left list, Development Blog intro on the right](./assets/2026-07-31-reading-the-blog-from-inside/welcome.png)

Opening a post with media was the interesting bit. Posts reference assets as
`./assets/<slug>/foo.png`. A WebView's content is rooted at the *page* URL,
not the markdown file, so relative paths would 404. `rewriteBlogAssetUrls`
resolves them against `blog/` before `loadHtml`. Confirmed in the reader:
waveforms load at 990×572, the three MacinTalk WAVs reach `readyState` 4.

![MacinTalk post scrolled to the waveform figure — Zarvox / Cellos / Trinoids envelopes rendering from blog/assets/](./assets/2026-07-31-reading-the-blog-from-inside/macintalk-media.png)

## The small traps

- **History.** First draft used a cursor-into-a-stack model. Back already
  moved the cursor, then `push(..., record=false)` saw "current === next"
  and no-op'd — so Back never painted. Copied Help's two-stack
  (`back`/`forward` + `current`) instead.
- **EmptyState API.** Reached for a React-flavored `{ icon, title, message }`
  object. The toolkit's `EmptyState` takes a string. Typecheck caught it.
- **`node` vs `bun` for the index script.** The Help builder imports a `.ts`
  helper and currently fails under plain `node` without
  `--experimental-strip-types`. Blog's script uses `bun` so the shared
  frontmatter parser imports cleanly. (Help's gate is a pre-existing
  cousin of the same issue — left alone.)

## Lessons

1. If the content already ships with the site, the reader is a UI problem,
   not a packaging problem. Don't invent a feed.
2. Generated catalogs beat hand-maintained lists for anything parallel PRs
   touch — as long as regeneration is the conflict resolution, not a human
   merge of JSON.
3. Relative asset URLs inside in-process WebViews need an explicit rewrite.
   The page URL is not the document URL.
4. Copy the history model that already works (Help) instead of inventing a
   third one.

Open **Blog** from the Start menu (Reference), or `blog:2026-07-08-resurrecting-macintalk`.
The archive was always here. Now it has a window.
