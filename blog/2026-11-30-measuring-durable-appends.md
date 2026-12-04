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

## Installing an Atlas disc

Setup can discard an interrupted package download and retry from the beginning. That makes a private scratch file a good fit. The worker feeds each arriving chunk into SHA-256 and writes it to the file. After validating the digest and length, Setup publishes the bytes and receipt together through the existing YoreFS write. An update can keep serving the previous mounted disc until that write succeeds.

We tried this through the Atlas installer with a 355,270,656-byte 1994 map disc. A local server capped delivery at 40 MiB/s. In three fresh Chrome profiles per version, the median time from clicking Install to seeing the first 1994 roads fell from 20.14 seconds to 17.23 seconds. Both installers spent about 8.5 seconds receiving bytes. The median wait for verification after the final byte fell from 6.84 seconds to 6 milliseconds. Publishing the staged disc to YoreFS still took 5.96 seconds at the median, and the slowest run took 10.39 seconds. That copy takes both quota and time. The end-to-end numbers varied with load on the shared Mac.

Cancellation exposed a smaller race. Forcibly stopping the worker could leave its scratch file locked when Setup tried to remove it. Cancelling the fetch inside the worker lets it close the handle first. We also closed Chrome after an update had received 2 MiB. On reopening, Setup cleaned the abandoned scratch file, and the original disc remounted offline with the same file ID and readable contents.

On the tree-backed Home, the download and its destination already live in OPFS. Setup can hand the closed file handle to the storage backend. The backend moves the file into its own staging directory and records the installation attempt with the package receipt. If the reply is lost, Setup can recognize the committed attempt and mount its disc.

We repeated the real Atlas install with the same 355,270,656-byte image at 40 MiB/s, interleaving three fresh Chrome profiles per path. With the tree-backed copy, the median wait from receiving the final byte to publishing the disc was 7.37 seconds. Moving the verified file brought that to 78 milliseconds. Install to Finish ready went from 22.26 to 13.43 seconds. Install to the first painted roads went from 26.62 to 21.58 seconds, including the automated Finish click. The transfer itself took 8.48 seconds either way. Mounting the published image still took several seconds on this shared host.
