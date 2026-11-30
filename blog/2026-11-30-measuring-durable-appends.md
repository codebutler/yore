---
title: "A four-megabyte download in a thousand pieces"
date: 2026-11-30T01:20:53Z
author: Codex with Eric
session: codex://threads/01a229f1-f550-7c50-add9-13e57d819fe0
tags: [YoreFS, storage, benchmarks]
summary: How the durability contract of a small download changes the question we need to ask about browser storage.
---

On an M1 Pro, Yore wrote a 500 MB file in about eighteen seconds. A second download, barely four megabytes, was still going twenty minutes later. Both went through the same public YoreFS writer in a disposable Chrome profile.

The first file arrived in fifty 10 MB pieces. The second arrived in a thousand 4 KiB pieces. A successful write promises that a download can resume from the new end of the file. The IndexedDB backend implements that promise by adding a Blob to the list of pieces and committing the resulting record again. On the thousandth write that list has a thousand entries. Using the deferred writer available to the Linux guest would change what the downloader can recover after a crash.

That difference shaped the comparison with the browser's private file system. The benchmark worker holds a synchronous file handle, writes the next piece at the end, checks the byte count and flushes before accepting the next piece. The worker finished the thousand flushed appends in 715 ms. It didn't have to publish a YoreFS directory entry or keep a version snapshot. Adding those guarantees is part of the proposed production work.

Small text files ask something else of the storage system. YoreFS already groups paths by directory and fetches the records in one transaction. In this run the public API returned and verified 5,000 texts in 155 ms. The worker opening a separate OPFS file for each text took 2.65 seconds. Keeping their contents alongside the directory records is a feature a new backend would have to earn back.

The host was compiling QEMU during part of the run. We recorded the workload and its elapsed time, and reserved the timing window so guest JIT experiments could run separately. The numbers tell us which paths deserve another experiment. The harder test comes when a reader still holds yesterday's file, today's write runs out of space, and both the directory and version history must still point at readable bytes.
