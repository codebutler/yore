# Browser file storage proposal (#2558)

**Issues:** #2558, #2559, #2562

The [current architecture decision](yorefs-storage.md) preserves the YoreFS/VFS API. The browser uses OPFS for actual files and IndexedDB for extra Yore metadata. Native real files use filesystem attributes where supported. The original proposal and baseline below are retained as measurements and alternatives.

This proposal is ready for discussion. Eric's approval follows the Chrome and Safari baseline. This change only exercises disposable storage from a benchmark.

## Proposed storage layout

Start with A. Use a fresh IndexedDB catalog for the inode tree, parent/name indexes, sessions, version records, chunk ownership and small values. Keep small text inline so a single indexed transaction can still answer a directory-sized readTexts. Store large content and disk extents under an exclusively owned OPFS directory. Choose the inline cutoff from measured file distributions and a size sweep before enabling placement. File-per-row OPFS is a comparison point for the cost of putting small text into separate files. SQLite catalog performance needs a separate measurement.

B would put the same catalog in a vendored SQLite worker. Its transactions can cover all the catalog operations, but external file publication still needs the protocol below. B trades the current transaction adapter for a new schema, SQLite VFS selection and a worker boundary on every metadata operation. For a B prototype, SQLite’s opfs-sahpool VFS fits the existing single-owner lock. Reserve a separate pool directory and disable automatic clearing on initialization failure in a pinned release that supports it. Benchmark catalog startup and batch reads with the actual schema before choosing B. [SQLite persistence documentation](https://sqlite.org/wasm/doc/trunk/persistence.md)

C adds a recovery log and indexes maintained by this project without eliminating external byte publication.

## Ownership, durability and quota

Acquire the existing origin-wide yore.profile lock before touching either store. Reuse the blocked-tab notice, retry and handoff from #2568. During handoff stop admitting new operations, drain writer and version queues, flush and close worker handles, then release the lock. The requesting tab must acquire it before startup and collection.

Write replacement content under a fresh generation ID, check the full write count, flush and close it, then commit the new length and reference in a single catalog transaction. Retain the previous generation until commit. Append-only content can extend the tail beyond the committed length, flush, and publish the new length. Readers use the length of their committed snapshot. A retry first truncates an unpublished tail. Never overwrite bytes visible to an older version or active reader. Disk range writes use copy-on-write extents and commit the new extent map as a unit.

The transaction that changes a file also captures its prior version, updates session/burst state and increments or decrements content references. Version packing stages verified hash-addressed bytes first. One transaction replaces the raw snapshot with its chunk list and adjusts all refcounts. A failed transaction retains the previous snapshot. Garbage collection at exclusive boot marks current files, versions, disk maps and committed chunks before sweeping only the owned generation directory. During a live session defer unlink until the last active reader releases its pin. An interrupted sweep may run again.

Storage estimates inform large allocations. Every short write, flush failure, close failure and quota exception must reject the operation before metadata publication. A failed metadata commit may leave an orphan. On the next exclusive boot the previous content is readable and the orphan collectible. Test all boundaries by terminating the worker or injecting a failed operation, reopening a disposable origin and comparing exact bytes, lengths, versions and refcounts. Include progressive downloads that expose a durable prefix after each successful write. Settings already exposes the persistence request from [#2565](https://github.com/codebutler/yore/pull/2565). Include a private-window probe for directory access, worker writes and quota refusal in each target browser.

## Access and consumers

A browser mechanism under sdk/platform owns the namespace, extent reads/writes, handle leases, flush and close. A public storage object supplies the same operations to ordinary callers and engine workers. Probe actual overlapping opens on a scratch file including read-only and readwrite-unsafe sync access and createWritable modes. An ignored options dictionary can silently grant exclusive access. Use shared handles only when the required combinations work, keep one writer per extent, and serialize publication through the catalog owner. Page callers use async APIs. In exclusive-only browsers the storage worker owns sync handles and serves range requests. Log the selected path once behind yore.files.opfsDebug with prefix [vfs-opfs]. Verify identical bytes and durability under both paths, including a forced exclusive-only harness, a failed quota allocation and a real two-tab handoff. If durable storage is unavailable report the failure before accepting a durable write.

- Disc packages, imported media, archives and downloads keep their current /Home paths and APIs. Snapshots and forks pin immutable generations. Preserve Blob snapshot semantics and include external content in browser profile export.
- Linux state-disk frames already live in the VFS. Keep separate MMU and no-MMU state and commit new extents before publishing a frame manifest. Preserve the journal's choice of the last complete generation. The native disk journal stays host-owned.
- Machines already writes CBHD overlays, snapshots and NVRAM through the VFS. Preserve base-image identity, guest block addressing and per-VM paths. Measure each switch with #2556 independently of guest JIT timing.
- Atlas street indexes are regenerable and private to their disc edition. Switch last to a shared namespace with atomic publication. Keep existing validation, edition invalidation and its in-memory fallback.

## Rollout gates

1. Publish measurements for both browsers with environment, workload and cache conditions. Approve the design before landing any store implementation.
2. Implement and test the browser mechanism, catalog and public object on disposable profiles. Include quota, killed-writer recovery, forced handle fallback, two-tab handoff, version packing, export and restore.
3. Switch the VFS and each disk consumer with before/after timings and filesystem contract tests. The ticket specifies a clean break: new catalog, empty profile, removal of legacy yore-vfs data and adapter at cutover. There is no conversion phase. Native hosts keep their existing mechanisms.
4. Switch Atlas, repeat measurements, then close the issue when the acceptance checks pass.

## Chrome baseline and OPFS byte-storage probe

Single run on an Apple M1 Pro (10 cores, 32 GiB), macOS 27.0 (26A428), installed headless Chrome 158.0.8127.88, pinned agent-browser 0.38.2. Disposable profile on a dedicated loopback origin, service-worker desktop at 277b7ac9b2. The 11.29 GB reported quota was sufficient, and persistence was not granted. Times are milliseconds, rounded to 0.1 ms.

| Workload | Current IndexedDB | Worker OPFS | Safari 27 |
|---|---:|---:|---|
| 5,000 small texts, ordered values checked | 155.0 | 2,652.9 | Pending |
| 500 MB sequential, 50 durable 10 MB writes | 17,512.9 | 200.5 | Pending |
| Same file, 128 random 4 KiB reads | 29.3 | 4.9 | Pending |
| 1,000 durable 4 KiB appends | 1,385,390.3 | 714.5 | Pending |
| 128 random 4 KiB writes in a 1 MiB disk | 467.6 | 27.1 | Pending |
| Cold storage open through first record in 10k fixture | 46.4 | 10.5 | Pending |

The current side uses YoreFS readTexts, openWrite and Blob range reads. The disk row uses the Machines convention of replacing the sparse-image Blob with versioning disabled. An initial disk run inadvertently used ordinary file versioning and was excluded. The corrected disk sample used a new directory on the same seeded profile. OPFS uses one file per text and worker sync handles for the large files, flushing every write. A fresh Chrome process opened each backend before the desktop touched storage for the cold sample; filesystem caches were uncontrolled. The cold-open figures measure the storage lookup, excluding browser startup and desktop initialization.

QEMU JIT timings were held until these runs finished. A background QEMU toolchain build overlapped part of the IndexedDB run; sampled one-minute host load ranged from 10 to 76. Treat these as exploratory elapsed times. The OPFS probe also excludes production catalog, crash-consistency and worker RPC overhead. The measurements do not establish a production speedup or SQLite performance.

## Reproducing the measurements

Use a fresh browser profile and a dedicated loopback port with at least several GB of free space. Start the repo's production-path dev-server.py on that port. Open the desktop at 127.0.0.1 with the query `?user=bench2558&saver=0&welcome=0` and wait for desktop boot. Through agent-browser eval, invoke these independently and retain the results in milliseconds. A long run can exceed the driver's command timeout: start the promise in the page and retrieve its result in a subsequent eval.

```js
void import("/scripts/perf/opfs-baseline.ts").then(async (bench) => {
  try {
    window.idbTimes = await bench.runBaseline("idb");
    window.opfsTimes = await bench.runBaseline("opfs");
  } catch (error) {
    window.benchError = String(error);
  }
});
```

The fixture seeds 10,000 short texts, checks 5,000 ordered results, writes 50 × 10,000,000 bytes, then verifies 128 deterministic 4 KiB range reads. A separate writer appends 1,000 × 4 KiB. The disk fixture updates 128 distinct 4 KiB blocks in a 1 MiB image and verifies them after reopen. The IndexedDB side uses the public VFS for timed content operations. A disk update publishes a replacement Blob, as Machines does for its overlay. The OPFS worker uses one file per small text, a sync handle for each large file, and flushes every successful write. This comparison includes YoreFS dispatch and metadata work only on the current backend. It measures the opportunity for byte storage, while production before/after measurements must include equivalent catalog, worker messaging and crash-consistency costs.

The inline `open` sample is a warm connection/handle lookup. For the cold sample close the disposable browser fully, relaunch with the same profile, and navigate to an inert same-origin resource such as /package.json. Before the desktop opens its database, call `(await import("/scripts/perf/opfs-baseline.ts")).coldOpen("idb")` from an async eval. Repeat with another browser restart for `"opfs"`. This measures storage open through first named record access with browser caches cold and OS caches uncontrolled. Discard the disposable profile after collecting both results.
