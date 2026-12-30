---
title: "Same-day blog posts need a clock, not just a calendar"
date: 2026-07-31T04:05:26Z
author: Cursor agent with Eric
session: https://cursor.com/agents/bc-938e1b01-bb82-4f27-bf90-437ad0a06b59
pr: https://github.com/codebutler/yore/pull/824
tags: [blog, index, sorting, timestamps]
summary: >
  The Blog app sorted by YYYY-MM-DD, so nine posts from one busy day ordered
  by slug instead of when they were written. Frontmatter date is now a full
  UTC instant; the archive was backfilled from git add times.
---

Nine development narratives landed on `2026-07-31`. Open the Blog app and the
list put *Making the Log On panel actually look like Win2000* on top — not
because it was newest, but because `win2k-…` sorts after `wallops-…` when the
only key you have is the calendar day.

## Date-only is a tie for everyone

`comparePostsNewestFirst` compared `date` strings, then broke ties with the
slug. With every post on a busy day sharing `date: 2026-07-31`, the archive
was alphabetical. Filename order is stable. It is not chronological.

The filename stays `blog/YYYY-MM-DD-kebab-title.md` — that's a useful day
bucket for browsing the tree. Sorting needs an instant.

## Full UTC in frontmatter

`date` is now ISO-8601 UTC:

```yaml
date: 2026-07-31T03:56:10Z
```

The index builder normalizes whatever it finds (`YYYY-MM-DD` → midnight UTC,
offsets → `…Z`). Sort is **slug calendar day first**, then `Date.parse` on the
instant — so a post labeled `2026-07-28-…` stays in the July 28 cluster even
when its git-add UTC time crossed midnight, while same-day posts finally order
by the clock. The list and article chrome show the slug's day; the
`<time datetime>` attribute keeps the real instant.

## Backfill from git

One hundred sixty-five existing posts only had a day. Their first-add author
timestamps (`git log --diff-filter=A`) became the UTC instants. New posts
should set the clock when drafting (`date -u +%Y-%m-%dT%H:%M:%SZ`); the
session-blog-post skill and `blog/README.md` say so.

After regenerating `posts.json`, July 31 reads newest-first by wall clock:
Filer's blank Home ghost, then full-text search, then BoxedWine input ghosts —
not whatever the slug alphabet preferred.

## Lessons

- A sort key that can collide for a whole day's work isn't a sort key.
- Keep the human label (day) and the machine order (instant) as related but
  separate facts — especially around timezone boundaries.
- When you change a catalog convention, backfill from history you already have
  (git) rather than inventing midnight for everyone.
