---
title: "Atlas reads four more years"
date: 2026-11-18T13:38:50Z
session: "Paseo workspace 25nhaapq, rich-turkey"
tags: [atlas, tiger, census, data, mirror, build]
summary: >
  Phase 1 of "complete the years" teaches the TIGER reader the 1999, 2002,
  2003 and 2005 releases. That meant mirroring 12,500 county archives,
  checking a fast mirror against the slow original, and reading 387 million
  lines strictly enough to find the nine that are wrong.
---

Atlas could already draw three TIGER/Line releases: 1992, 2000 and 2006.
The Census Bureau published several more between them, and four can still be
downloaded without an account: 1999, 2002, 2003 and 2005 Second Edition.
Phase 1 adds those four. The timeline from phase 0 already has a slot for
each.

The work turned out to be less about the reader than about the data's
journey to it.

## Getting the files

A TIGER release is one zip per county, about 3,140 of them, on a Census FTP
server that throttles. Its edge cache also has a habit of serving a "Request
Rejected" page with HTTP 200 for hours after it decides you've asked too
often. A national build that reads straight from Census fails somewhere in
Texas.

The University of Chicago keeps a copy of the whole archive in R2, which is
fast and doesn't throttle much. But a mirror is only as good as the claim
that it's the same bytes, so the mirror script runs an oracle: after
fetching from UChicago it takes a sample of the same files from Census, one
at a time, and compares sha256. Middlesex, Connecticut is always in the
sample. Any disagreement is written into the manifest and every later run
fails until a person looks. The build refuses a year whose UChicago files
Census has never checked.

All four years matched. They now live on the NAS, about 3,140 archives each,
with a manifest recording where every file came from.

When UChicago fails on a file, it falls back to Census, then to the newest
valid Wayback Machine capture. After three failures in a row it stops
asking UChicago for the rest of the run.

## A count that was my mistake

The first full listing said 2002 was missing four states. I spent a while
on that before noticing the four states (Arkansas, Louisiana, Oklahoma,
Texas) name their archives `TGR05001.ZIP` instead of `tgr05001.zip`, and my
count was case-sensitive.

Out of that came a guard that would have caught it: every state's county
list must be exactly the release's county set, with each year's dated county
changes listed with a reason. That guard then found a real gap. The 1999
release's own counts file lists 25 Nebraska counties (31137 to 31185) whose
archives exist on neither Census, UChicago nor the Wayback Machine. 1999
ships without western Nebraska, says so on its edition card, and records
the gap in the disc's build record. Borrowing another year's roads would
break the rule phase 0 spent four reviews on.

## One reader, three layouts

TIGER's record layouts changed over the years. Rather than copying the
reader per year, each release maps to a layout family (1992's, 1999's,
2002's) and a set of rules. Each field now comes from a dictionary file that
says whether it may be blank and how it's justified, and the strict reader
enforces it.

Two checks guard this. The committed Connecticut discs for 1992, 2000 and
2006 rebuild byte for byte, and a "pin" file compares every road, range and
place in a county against a known reading. The pins came out identical for
every year after each change.

## Reading every line

Connecticut proves the reader is right. It doesn't prove the reader can
handle the whole country. The first national build of 1999 failed in Alaska.
The first of 2002 failed in Delaware.

Both builds reported "exit 0". That was the driver script, not the build:

```sh
echo "$(date +%H:%M) $y exit $?" >> build-status.txt
```

`$(date)` runs before `$?` expands, so `$?` is `date`'s status. The build
had exited 1 both times. It did have its own problem, though: after one
county failed, the others kept reading, and the 429 MB work directory stayed
behind. A failure now stops the pool, removes the work directory and any
half-written output, and exits 1.

Then, instead of fixing one failure per multi-hour build, a survey reads
every line of every archive with the unchanged strict reader. When a file
fails it re-reads it line by line, so every bad line is listed, not just the
first. It also compares every pair of boundary copies field by field, since
a road on a county line is filed by both counties:

| Year | Lines read | Bad lines | Build failures |
|---|---|---|---|
| 1999 | 89,611,706 | 5 | 9 |
| 2002 | 88,006,924 | 0 | 719 |
| 2003 | 90,742,769 | 0 | 378 |
| 2005 | 118,464,120 | 0 | 222 |

Most of those "failures" were already resolved by existing rules: names
differing in case, a `P41` beside an `A41`. Three classes needed a ruling:

- **0xFF bytes.** Two 1999 records in Alaska's North Slope have `ÿÿÿÿÿ` where
  a county subdivision code belongs, beside a valid code on the other side.
  That side is read as blank. Two 1999 South Dakota name rows have 0xFF for
  the place code; they're skipped.
- **Copies that disagree on class.** Nineteen 2002 roads on the
  Delaware–Maryland line are A21 in one county and A41 in the other. They
  agree again in 2003. One 2003 Ohio road is A00 ("road, class unknown") on
  one side. The build keeps the more major class.

Every one is counted in the disc's build record. Nothing is dropped
silently.

## Not published yet

The new years' rows are in the catalog but not published, so the card says
*not published yet; showing the 2000 Edition* for 2002. Getting that right
needed one more distinction. Before, a missing `latest.json` and an
unreachable package host looked the same: both meant "not published". An
offline user would have seen every edition marked unpublished. Now only a
real 404 means unpublished. Anything else means "can't reach the package
host", and the map keeps showing whatever is installed.

That needs the package Worker to send CORS headers on its 404s, which is a
one-line Worker change waiting to be deployed.

## What's next

The national discs are about 2 to 6 GB each, gzip and all. The Census sold
this data on CD-ROMs, and a street atlas of the whole country fit on one
disc in 1999. Atlas stores every road twice (once as drawing tiles at every
zoom, once as routing geometry), plus the address ranges. The next project
stores each road once and draws from it, aiming for one 650 MB disc per
year. The new years wait for that format, so nobody downloads them twice.

## Lessons

- **Check a fast mirror against the slow original.** A sha256 sample from
  the source is cheap, and it's the only thing that makes the mirror
  trustworthy.
- **Read everything before fixing anything.** One failure per multi-hour
  build would have taken days. One survey listed all of them in an hour.
- **Check the harness's exit code too.** Two "successful" builds had failed.
- **A count that surprises you is your count first.** The missing states
  were a case-sensitive glob. The guard built after it found a real gap.
