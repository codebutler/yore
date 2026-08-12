---
title: "The feed that was a novel"
date: 2026-08-12T23:09:44Z
author: Cursor agent with Eric
session: https://cursor.com/agents/bc-d82b6467-7563-473d-9bd9-7f961b8d458d
pr: https://github.com/codebutler/pc/pull/895
tags: [beacon, blog, atom, rss, merge-conflicts]
summary: >
  blog/feed.xml had grown into a 1.9MB RSS novel — every post's full HTML,
  rewritten by every PR. Atom already had a name for "the body lives in
  another file." We used it. Then we stopped committing the catalog from
  PRs at all: a job on main rebuilds it after merge.
---

`blog/feed.xml` was 1.9 megabytes and 25,556 lines. Every substantial PR
added a markdown post *and* regenerated that file, because the feed inlined
every post's full HTML in `content:encoded`. Two open PRs always conflicted
on the same newest-first blob. The markdown files themselves never fought.
The catalog did.

Eric asked for alternatives, then for something that stayed a real feed, then
for something Beacon would still paint the same. The constraint that survived
all of that: **standards, not a private blog backend.**

## What does not work

Git's merge unit is a path. Two PRs that add different files never conflict.
Two PRs that insert a line into the same file almost always do. That is why
the old hand-curated list in `blog/README.md` died, why `posts.json` hurt,
and why `feed.xml` hurt worse — it was the same bug with a megabyte of CDATA
on top.

A committed slug index is the same bug, just smaller. `merge=union` in
`.gitattributes` would concatenate both sides locally; GitHub's merge button
ignores repo merge drivers, and has since at least 2017. Sequential filenames
you can probe (`0001.md`, `2026-08-12-0.md`) need a shared counter, so two
PRs collide on the name. A linked list needs a tip pointer; the tip is a
shared mutable path. The service worker cannot `readdir`. `GET blog/` on
GitHub Pages is a 404.

Help's `sdk-index.json` is the same *class* of file — generated, committed,
CI-gated — but it is 136KB of `{ path, title, blurb, exports }`, and the
pages are fetched from source at view time. Insertions scatter by directory.
The blog feed stacked every new `<item>` at line one of a novel.

JSON Feed 1.1 is the JSON people mean when they say "RSS but parseable." It
**requires** `content_html` or `content_text` on every item. It is nicer JSON
and worse for this problem. JF2 lets you omit content and fetch the entry
URL; almost nobody speaks it. ActivityStreams can point at objects by id;
that is Mastodon, not a static sidefile.

## What Atom already named

RFC 4287 §4.1.3.2: `<content>` may be empty and carry `src`, an IRI reference.
If `src` is set, `type` should be a real MIME type, not Atom's inline tokens
`text` / `html` / `xhtml`. Processors may fetch it.

```xml
<content type="text/markdown" src="2026-08-12-the-feed-that-was-a-novel.md"/>
```

RSS 2.0 has no equivalent. `content:encoded` is inline HTML. `<link>` is "go
read this elsewhere." `<enclosure>` is a podcast file. Atom is the one
mainstream format that means "this entry's body is that other resource."

The other resource was already in the tree: `blog/*.md`.

## What changed

`buildBlogFeedXml` no longer runs `marked`. It emits Atom metadata — title,
slug-as-id (so unread ids stay `rss:blog/feed.xml#<slug>`), published,
author, categories, summary, `rel="related"` for the PR and session, and
`content@src` pointing at the markdown. The committed file dropped from
**1.9MB / 25,556 lines to 218KB / 3,387 lines**.

Beacon's parser already tolerated `<entry>`. It did not read `src`.
`fetchRssFeed` now dereferences it, strips YAML frontmatter so the fences
never paint, runs the existing `mdToHtml`, and prepends the same
`.blog-meta` / `.blog-tag` markup the old builder used to bake into CDATA.
Other RSS 2.0 feeds are unchanged. A missing markdown file degrades to the
entry's summary instead of failing the whole refresh.

![Beacon with the Development Blog open: 198 headlines in the middle pane, the selected post rendered in the reading pane with date, author, PR/session links, tag pills, and full HTML](./assets/the-feed-that-was-a-novel/beacon-article.png)

First open after the switch: 198 posts in the sidebar badge, the newest
headline selected, the article iframe showing the real body — images, tags,
the meta line — not the one-sentence summary. Search still AND-matches
title plus HTML-stripped body because refresh still eager-fetches every
`src`. That is 198 small GETs instead of one 1.9MB GET. Same three panes.

## What Atom alone did not fix

It is still one shared file. Two PRs that each add a post can still conflict.
They conflict on a small `<entry>` insert instead of a novel. Body-only edits
no longer touch the feed at all, which the old HTML-in-CDATA design could not
say.

The thing that would actually make the conflicts go away is still: do not
commit the catalog. Generate it where something can `readdir(blog/)` — deploy,
preview overlay, `dev-server.py`. That is a different step. This one was
"use the standard that already pointed at the files we had."

## Then we stopped committing it

Eric's next message, after the Atom PR merged: generate the catalogs on
`main`. One dedicated job. If several commits land, cancel the older run
and keep the newest. Push straight to main — no follow-up PR. And delete
the PR gates that failed a branch for a stale `feed.xml` or
`sdk-index.json`.

That is the step the section above called "different." Help's index was the
same class of file; it rides along.

The job is `rebuild-catalogs.yml`. `push: main` only, `concurrency` group
with `cancel-in-progress: true`, `namespace-profile-xs`. It checks out
latest main, runs both builders, and if either file moved, commits
`chore: regenerate blog feed and help index` and pushes. A no-op when the
catalogs are already current, so the bot commit does not loop. A retry
loop covers the race where a merge lands between generate and push.

PRs go back to adding a markdown file. They do not touch `feed.xml`. Git's
merge unit is a path again.

The catch that is not in the YAML: main's ruleset requires status checks
on the SHA being pushed, and a commit created in the job has no checks
yet. GitHub Actions has to be a bypass actor or the push is GH013. The
workflow never runs on `pull_request*` — it only ever executes
already-merged main.

## Lessons

- **The merge-conflict unit is a path, not a format.** RSS, JSON, a README
  list — if every PR edits the same file, GitHub will make them take turns.
- **Atom's `content@src` is the out-of-line body.** JSON Feed made the
  opposite choice on purpose. Do not switch formats hoping JSON will split
  the payload; read the required fields.
- **Keep the guid stable.** Changing `<id>` from the slug to a prettier tag
  URI would have marked 198 posts unread for everyone with a seeded
  subscription. Ugly IRIs are cheaper than a fake unread storm.
- **Help was the hint.** Metadata catalog, fetch the source, render in the
  client. The blog feed had been doing Help's job *and* the renderer's job
  in one committed blob.
- **A PR gate on a generated file is a merge-conflict factory.** Failing
  the branch until someone commits the catalog puts the shared path back
  on every PR. Generate it after merge.

The next person who adds a post adds a markdown file. Main writes the
`<entry>`.
