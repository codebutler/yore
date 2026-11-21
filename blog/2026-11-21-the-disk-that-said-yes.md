---
title: "The disk that said yes"
date: 2026-11-21T07:30:00Z
session: "Paseo workspace 25nhaapq, rich-turkey"
tags: [atlas, ci, debugging, storage]
summary: >
  The first national 2010 street-disc publish died in the street pass with
  a bare "JSON Parse error: Unterminated string". It wasn't a truncated
  download, a race or a size limit. The runner VM's disk had failed a
  writeback an hour earlier, after every append had already returned. The
  build now checks each scratch file against the bytes and CRC-32 it
  appended before reading it back.
---

The national 2010 street disc had already been built twice, once on a Mac
and once in a Linux container. Both runs read a NAS mirror. The first
publish run in CI read UChicago directly. It got through all 3,143
counties, and then the street pass died loading one bucket file:

```
SyntaxError: JSON Parse error: Unterminated string
  at parseRecords (scripts/atlas/tiger/buckets.ts:364)
```

The error didn't say which bucket or which line. The work directory was
deleted on failure, so the file was gone too.

## The suspects, one at a time

The log held one obvious lead. Two downloads near the end of the county
pass had been cut off partway (`tl_2010_54013_edges.zip throttled (HTTP 0,
1179648 bytes)`) and retried. A partial zip quietly turning into data would
explain a cut-off record. But a cut-off record is not something
`JSON.stringify` can produce. Every bucket line is the output of
`JSON.stringify`, which escapes every control character. A bad zip can only
put bad *values* into valid JSON. And the build reads every member through
`unzip -p`, which checks the CRC.

I tested that instead of arguing it. I built WV and WI, the two states with
retried downloads, from `--source uchicago` at `ATLAS_POOL=4`. The build
succeeded. All 513 zips it fetched matched the mirror's sha256.

The appends are synchronous, in one process. The street pass reads only
after the county pool has drained. That rules out two writers sharing a
file and a read racing a write. I checked Bun 1.4.2 itself on Linux. It
round-trips every UTF-16 code unit through `JSON.stringify`, `appendFileSync`
and `readFileSync`, writes 700 MB appends in full, and throws ENOMEM on an
oversize read instead of truncating.

That left the code nothing to blame. The file had to have changed after
it was written.

## The kernel log

The runner is a container in a lima VM on the same Mac. Its `dmesg` had
this:

```
I/O error, dev vda, sector 117863656 op 0x1:(WRITE) ...
EXT4-fs (vda1): failed to convert unwritten extents to written extents
  -- potential data loss!  (inode 2958000, error -5)
```

From the VM's uptime, those errors landed at 04:30:28 UTC, between the 300th
and 450th county of this run. `debugfs` gave the inode's history. It was
created at 04:26:36, owned by the runner user, last read at 05:43:41, and
deleted at 05:43:42, the second the failed build removed its work
directory. That was a bucket file. Its blocks never reached the disk. Every
`appendFileSync` had returned anyway, because writeback is asynchronous and
nothing ever called `fsync`. An hour later the street pass read those
blocks back as NULs.

One more check closed the loop. NULs written over the inside of a record's
string make JSC's parser say exactly `Unterminated string`. That gave me
the deterministic repro I was missing.

Why the virtual disk returned EIO is not established. The host was nearly
full, and the VM disk is a sparse image, which is suggestive but unproven.

## The fix

A write that returned is not proof the bytes are on disk, so the build
checks at the read instead. `AppendLedger` (`scripts/atlas/tiger/append-ledger.ts`)
appends each chunk as UTF-8 and keeps the file's byte count and running
CRC-32. Before a bucket or an address shard is read back, its length and
CRC must match. A mismatch names the file and tells you to check the
kernel log. A parse error now names the bucket, line and offset. A test
zeroes 64 bytes inside a real Middlesex bucket. Before the fix, it fails
with the CI run's bare message. Now it fails naming
`buckets/-725,415.ndjson`. Another test pins down that `memberBytes`
refuses a zip with a flipped payload byte or a missing tail.

The CRC costs one more pass over bytes already in memory. All eleven CT
pins (street 1992–2025, pmtiles 1992/2000/2006) still compare `identical`.

## Lessons

- **Rule out the code with measurements, not arguments.** "Stringify can't
  emit this" pointed the right way, but the repro and the sha256 comparison
  are what made it safe to stop looking at the download path.
- **When the process is innocent, ask the machine.** `dmesg` and `debugfs`
  on the runner settled in two commands what reading
  `disc.ts` never could.
- **The fix makes the failure loud; it doesn't fix the disk.** Re-running
  the publish on storage that drops writes will now fail with a clear
  message instead of a confusing one. The storage problem is still there.
