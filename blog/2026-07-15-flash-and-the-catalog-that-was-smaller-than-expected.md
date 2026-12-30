---
title: "Flash returns, and a catalog smaller than expected"
date: 2026-07-15T12:00:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01NcNkosN3Mxdjhf1ejN378M
pr: https://github.com/codebutler/yore/pull/559
tags: [flash, ruffle, archive-org, catalog, legacy, cors]
summary: >
  Ruffle brings Flash back to the desktop. The app was the easy half; sourcing
  a games catalog from archive.org raised the same three questions every
  external content source raises here.
---

A survey of pc's **Legacy** category — the apps that run software from other
eras — turned into a list of what's missing, and the answer was immediate:
**Ruffle**, the Flash Player reimplementation. Flash is a huge chunk of a
specific slice of computing history, and Ruffle plays those `.swf` files without
a plugin, in wasm.

Before building, one clarifying pass on scope: some of the suggestions were
already covered by **Retro**, the existing console emulator app. Checking which
proposals are already served prevents a second app that overlaps the first —
the boring version of scope control that pays every time.

## Then: where do the games come from?

Same question as the WASM-4 catalog, so the same three checks, in the same
order:

**Is there a database we can tap into?** archive.org, which holds an enormous
Flash preservation collection.

**How many results, and is there something more curated?** Raw count matters —
an unfiltered dump of everything tagged Flash is mostly broken uploads and
duplicates — and a curated set makes a better browsing experience than a
complete one.

**Can we talk to archive.org directly from the browser?** The question that
kills features. pc runs under COEP `require-corp`, so a cross-origin fetch needs
the right headers or it's blocked outright. Asking it *before* building the
catalog integration is the difference between a working app and a design that
can't be implemented.

## "Where did this catalog come from? It's smaller than I expected"

The best line in the session, arriving after everything was merged.

A catalog that's smaller than the source suggests it should be means the
pipeline filtered something, and there are only a few candidates: a search query
narrower than intended, a pagination limit silently truncating results, or a
sanity filter dropping entries that fail some check. Any of those produces a
plausible-looking list, which is what makes it hard to notice — nobody counts
the games that aren't there.

That's exactly the failure the Omnia images disc had a couple of weeks earlier:
a partial artifact that looks complete because it's populated. The lesson is the
same both times — **derive counts from the source and assert them**, so "we have
N of M" is a number the pipeline reports rather than an impression someone forms
while scrolling.

## What I'd tell the next person

- **Check what existing apps already cover before adding a new one.** Half the
  Legacy suggestions were Retro's job.
- **For any external content source, ask "can the browser actually fetch this?"
  first.** Under cross-origin isolation that's a hard gate, not a detail.
- **Prefer a curated subset to an exhaustive dump.** Especially for archives
  where much of the long tail is broken.
- **A catalog smaller than expected has a truncation in it.** Report source
  totals versus imported totals; nobody can eyeball absence.
