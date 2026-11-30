# YoreFS with file and directory handles

**Decision for Eric, proposed November 30, 2026.** Use OPFS for browser persistence. Give apps file and directory handles. Put the protected Home namespace, ordinary document content and history together in a SQLite database on OPFS. Give unversioned working disks and explicitly file-backed bulk data their own native OPFS files. Files selected for publication from that area become immutable generations. This is option B with two clearly different write contracts. A separate IndexedDB catalog offers little benefit in the matched Chrome experiment.

A user should be able to save a document, rename it while an editor has it open, undo a bad save and run a guest that writes thousands of sectors. These operations need different guarantees. A raw disk needs a stable byte address. An editor needs a stable **document** even when its name and every byte change. A saved VM needs a consistent set of components. Exposing a browser handle to arbitrary storage for all three loses those distinctions.

## What the measurements buy

Elapsed milliseconds on an M1 Pro with Chrome 158. Each catalog used a dedicated worker. Each acknowledged large append published the content and length. The IDB column here measures the candidate hybrid design. The earlier 23-minute append result measured today's Blob-array writer.

| Operation | IDB catalog + OPFS file | SQLite catalog + OPFS file | SQLite 64 KiB BLOB rows |
|---|---:|---:|---:|
| Shipped VFS readTexts, 5,000 requests into 10,000 records | 44.7 | 25.5 | 26.5 |
| Fresh Chrome process, new worker through first named lookup | 36.9 | 70.8 | 73.2 |
| 500 MB, 50 durable publications | 471 | 543 | 1,344 |
| 128 random 4 KiB reads of that file | 8.5 | 8.2 | 20.7 |
| 1,000 durable 4 KiB appends | 996 | 2,001 | 2,315 |

Three profiles per layout. For the last column's short appends each input occupied one 4 KiB row. In the large-file trial 10 MB SQLite rows wrote in 1,273 ms but took 513 ms for the range reads. Chunk geometry matters. Every batch checked ordered values, duplicates and nulls across directories. A native tree with one file per text took 5.2–5.8 seconds for the same query on one profile using serial file opens. A warm native content cache and parallel opens could improve it. A cache must support invalidation and a cold rebuild.

On a 1 MiB disk, 128 individually acknowledged random 4 KiB writes took 59 ms through a native sync handle, 477 ms with native staged replacement, 522 ms with external extents and a SQL map, and 700 ms with SQLite blocks and a SQL map. Only the two mapped layouts retained and verified a pinned earlier disk. A guest checkpoint and a sector flush have different scope. These medians do not predict guest boot time.

At a forced worker termination, direct payloads contained 510 MB while their catalog exposed 500 MB. Truncating the unpublished tail restored agreement. SQL-contained payloads reopened with exactly 500 MB. In every case the retry completed and all 510 MB matched expected bytes. Cold times include worker and WASM initialization, with uncontrolled OS caches. The experiment omitted production version indexes, mount dispatch for bulk writes, and system power failure. The official loader, WASM and proxy totaled 1.57 MB raw, about 598 kB independently gzipped. Vendor them offline and budget for maintenance, first-load download and compilation. [Raw measurements, method and runnable harness](https://github.com/codebutler/pc/issues/2558#issuecomment-7267309098)

## Which facts survive a crash

| Fact | Authoritative representation | What can be rebuilt |
|---|---|---|
| Name, directory membership, identity | Catalog entry with stable volume-scoped ID, parent ID, leaf name, kind and current revision. A uniqueness constraint arbitrates sibling names. A directory move changes its parent edge. | Absolute paths, listing caches and lookup indexes. Opaque payload filenames cannot reconstruct a user's tree. |
| Document size and bytes | A revision descriptor gives logical length and maps to inline text, immutable SQL blocks, or a sealed external generation. The descriptor commits with the entry head. Native raw work files use their physical length. | Display size for a record, thumbnails and content search. Physical tail length cannot prove which durable append succeeded. |
| Metadata and named forks | The revision identifies the main stream, fork roots and versioned metadata, including type and creator. Placement and Trash origin are entry metadata. | Decoded icons and summaries. A missing resource fork differs from an empty one. |
| History | Retained revision descriptors, causal predecessor where retained, capture reason, timestamps and named pins. A prior name stored for display does not become the live namespace on restore. | Reachability and refcounts can be recomputed from roots. Labels, pruned history and old bytes cannot be derived from the current file. |
| Sessions | Durable session ID, attribution, participant list, boundary revision IDs and close/last-write state. A live writer lease is transient. | Open-session views. After reacquiring the exclusive profile lock, close abandoned sessions using their last committed activity. |
| Guest checkpoint | A manifest naming the machine, architecture/mode, base-image identity and exact committed RAM, disk and NVRAM generations as applicable. Publish the manifest last. | The assembled working disk and caches. A saved device or RAM state cannot be reconstructed from disk. |

SQLite owns the protected namespace. A small directory under OPFS contains the database's private pool; other directories contain immutable objects, temporary writes and raw working volumes. Keep all four disjoint. A native file under an immutable object ID has no user-visible name. Native user-selected directories, ISO mounts and remote exports retain their respective owners. A guest working volume and an Atlas cache can operate entirely with native files/directories. Give trusted consumers only the scoped handles they need.

## Three layouts against real operations

| Operation | Native tree is authoritative | SQLite contains files and metadata | SQLite catalog plus native objects |
|---|---|---|---|
| Rename an open file | A native handle followed an unlocked move in Chrome. An exclusive sync writer caused move to reject. Stable bookmarks across restart, versions and rename-over still require recorded identity and a recovery protocol for sidecars. | One transaction relinks the stable ID. An open managed handle follows it. Stage writes against the ID. | Same catalog transaction. The physical payload name stays put. |
| Replace a document with data and resource forks | A staged writable can publish one file at close. Publishing forks, metadata and a pre-save snapshot alongside it requires a journal or generation pointer, plus replay. | One transaction publishes the new stream roots, metadata, history and head. A failed commit leaves the prior revision live. | First flush fresh objects, then commit the same catalog transaction. Collect unpublished objects after recovery. |
| Version an append | A physical tail can grow quickly. A retained prior version needs a committed prefix length and protection against subsequent truncate/overwrite. A copy before mutation costs up to the full file. | Append immutable blocks and update the committed length in one transaction. Share prior blocks. | Flush an exclusive append then publish a new length. Readers pinned to earlier revisions stop at their length. Fork to a fresh generation before any overlapping overwrite. |
| Batch document text | Listing names is cheap; reading thousands of bodies takes thousands of file operations unless an index/cache stores bodies. Out-of-band writes invalidate such an index. | Indexed text rows allow one batch from the worker. | Same for inline texts. External bytes cost separate I/O; keep them out of catalog listings. |
| Random working-disk I/O | A worker can own the file and flush directly. A partially updated working image after a crash is possible. | A committed block map and immutable blocks can retain a snapshot per flush; all engine I/O crosses the storage worker. | Working sectors can be direct. A checkpoint uses a generation/map and an atomic pointer to the completed guest state. |

A native authoritative tree is attractive for an unversioned removable volume. Making it the protected Home contract would require a second durable identity/history system and a way to reconcile it with filesystem mutations. For a simple app document, one transaction is cheaper to reason about. The contained layout is also reasonable for ordinary large documents: the measured extra cost was about 0.8 s per 500 MB over B with external payloads. Use a native object when a consumer needs a real stable range source or an independent handle, such as a disc install or guest working disk. **Start with placement by access requirement.** An automatic size cutoff can wait for actual distributions and latency targets.

## Versioning as a layer

Place History on the storage owner's mutation boundary. All Home capabilities held by Filer, Wren, sync, remote writers, 9P, import and engine adapters call that owner. The dispatcher resolves all operands, checks volume protection and opens the transaction **before** truncate, overwrite, fork/metadata edit, unlink, move or destination replacement. It passes both source and destination preimages for rename-over. Watchers fire only after durable publication. A post-save callback cannot recover an overwritten destination.

Versionfs is useful precedent for intercepting destructive operations, including both sides of rename. Its stacked layer can intercept kernel operations; JavaScript cannot intercept another same-origin module calling navigator.storage.getDirectory(). Protected callers therefore receive managed handles, including in workers. Review the repo boundary for direct OPFS use. This guarantee covers cooperating Yore components. Host administrators, developer tools, arbitrary same-origin code and externally mutated host mounts are outside it. A native writable handle is irrevocable from the wrapper's perspective: issue it only for explicitly unversioned data. To enroll raw data in History, stop/drain writers, copy or seal a generation no outstanding writable handle can change, and publish that generation into Home. [Versionfs, FAST 2004](https://www.usenix.org/legacy/events/fast04/tech/full_papers/muniswamy/muniswamy_html/)

**1. Immutable contents and a mutable head (recommended for protected Home).** A staged editor save writes private blocks. At close, validate the entry and its base revision; one transaction retains the prior revision if policy calls for it, installs new roots and switches the head. Failure before commit leaves the old file readable; after commit the new file, forks and recorded history agree. A new name relinks the existing entry. Restore makes a new head and retains the displaced state, preserving today's name, parent, placement and Trash origin. Append can share an immutable prefix. Updating a partially filled tail with live pins uses copy-on-write. Use block maps that share unchanged ranges; copying a full 500 MB map per append would defeat the design.

**2. Pre-save snapshots beside a native live file.** Before destructive mutation, persist the old bytes, streams, ID, metadata and an intent containing both affected names. Stage new content; publish the live replacement and mark the intent complete. Recovery needs enough information to roll forward or restore *all* participants when the live rename succeeded but the metadata update did not. Restore is another protected replacement. Truncate and overwrite need a preimage; durable append-only can use an old length until the first overlapping write. Rename-over needs the victim's former contents even when the source looks like a disposable temp. Large guest files need deltas or full preimage copies. Native portable reflinks, atomic directory exchanges and filesystem-wide transactions are not assumed. This trades a simple current-byte read for extra commit states.

**3. Explicit checkpoints or session-only capture.** This is a retention policy that can sit on either representation. Open-session capture, close and named checkpoints protect intentional boundaries. A script overwriting a file before opening a session, or a temp rename-over between checkpoints, may otherwise leave no recoverable prior state. Using a native live tree still requires atomic replacement and consistency for each saved checkpoint. Guests naturally expose a checkpoint boundary when the VM is quiesced. Applying this policy to all documents would change what users can undo after autosave or a crash.

### Automatic restore points for protected documents

**Default behavior:** before the first committed destructive change in an editing burst, retain the immediately preceding revision. This applies to editors, scripts, imports, rename-over and guest-mounted Home writes. No per-save flag or History API call is required. A save becomes durable as soon as its own publication succeeds, even if the previous restore point still covers the burst. Merely opening, reading, closing without edits, or abandoning a stage creates no version. Creating an empty file has no prior document to retain. A no-op save of identical content and versioned metadata creates no restore point; compare known immutable stream IDs or hashes and verify equal content when identity alone is inconclusive.

An initial policy can reuse the present **5 minutes idle** and **60 minutes continuous editing**. At the next changed publication after either boundary, capture the old head and begin a new burst. A different logical writer (another editor session, script execution, sync peer or user) also starts a burst, even inside five minutes. Reopening a staged stream for each autosave by the same logical writer does not. Pass the caller identity through the storage service once per app document session or script run. If attribution is unavailable at an untrusted boundary, start a new burst on ownership handoff rather than merge changes from known distinct writers. End a burst on explicit end-of-editing session. A long-running editor needs no periodic wake-up when its bytes are unchanged. The hour limit is a tunable coarse checkpoint for active documents.

| Time | Activity | Durable head and visible history |
|---|---|---|
| 09:00 | Editor opens revision R0, then reads it. | R0; no new restore point. |
| 09:01–09:03 | First real save publishes R1. Two autosaves publish R2 and R3. | R3 is durable. History retains R0 once. |
| 09:04 | A script edits the document while the editor is open. | R4 is durable; retain R3 before the writer handoff. A stale editor stage must rebase or report conflict. |
| 09:12 | Same script session next modifies R4 after eight idle minutes. | R5 is durable; retain R4. |
| 09:13–10:15 | Continuous saves. User pins the 09:30 state as “Sent for review”. | Keep the named state until unpinned. The first changed save crossing the hour boundary retains its predecessor once. |

Capture and head publication share a transaction. If a required preimage or its metadata cannot be retained (quota, I/O, conflict), reject the destructive operation, release the stage safely and leave the old head visible. No silent fallback to an unversioned save. A failed manual pin leaves the existing history unchanged and reports the error. For external content a preexisting immutable reference often suffices; stage and verify any bytes that must be copied before catalog commit. Undo/restore makes the displaced current head recoverable. A deliberate purge has its own destructive operation.

The existing policy already groups by quiet time, elapsed burst duration and session changes. Explicit session open/close and rename/restore can capture versions today. The proposed change is **lazy session boundaries**: record session attribution immediately, attach the starting revision on its first change, and associate the final committed head with a dirty session when it ends. Session inspection can show both endpoints without manufacturing an edit version on open or on every close. Preserve protected dirty-session endpoints for the current 30-day window initially, and retain the current 20 MiB per-document budget for ordinary automatic history as an initial tuning point; labels protect important states independently. Deleting a label makes a revision eligible for collection. This borrows the disposable-checkpoint/pinned-snapshot distinction from NILFS2 without adopting whole-volume snapshots. [Existing retention policy](../sdk/system/files/internal/versions-policy.ts) · [NILFS2 checkpoints and snapshots](https://docs.kernel.org/filesystems/nilfs2.html)

For a temp-file rename onto an existing document, preserve the source identity as a normal move and archive the displaced destination identity/head as a recoverable tombstone linked to the replacement event. The prior destination handle reports removal and never writes into the new occupant. Filer's History view can follow the replacement event to the displaced document. Alternatively an editor that wants the same document ID uses its existing file's staged writer. Today a collision purges the victim's versions; retaining them for a defined recovery period is a **proposed behavior change**. Explicit permanent delete should purge at the documented boundary, while ordinary Trash remains a move and can be undone. A pin cannot promise survival of explicit permanent purge without an explicit product decision. [Current move, purge and restore](../sdk/system/files/internal/user-fs-core.ts)

GC roots include live heads, retained/tombstoned history under the agreed policy, named pins, protected session boundaries, saved guest manifests, temporary transaction ownership and active reader pins. On abort discard uncommitted rows; leave a failed external object unreferenced. Run exclusive recovery before orphan deletion, then unlink unreachable objects after all reader leases have ended. Keep deletion idempotent. Under quota pressure fail the save without discarding a pinned revision to make it succeed. Export walks the same durable roots including forks and history. Back up at a quiescent checkpoint or from a pinned snapshot; copying a live SQLite file alone is insufficient.

## A smaller public API

These are proposed signatures. The handle is a volume-scoped capability. Browser, native and virtual backends implement it. Applications can use paths for navigation, shell commands, file pickers and persisted user preferences.

| Interface | Core operations and meaning |
|---|---|
| Files | root() returns the mount-aware desktop directory; home() returns the protected Home directory. resolve(path) is an optional lookup convenience. knownDirectory(name) covers Documents and similar folders. |
| EntryHandle | kind, name, isSameEntry(other), move(toDirectory, name), remove(). Same-volume move preserves identity. Cross-volume move returns EXDEV; copying creates a fresh identity and is explicit. Removed or ejected handles fail. No handle silently re-resolves a stale path. |
| DirectoryHandle | getDirectoryHandle(name, {create}), getFileHandle(name, {create}), entries() and removeEntry(name, {recursive}). Each name is one component. Creating a new handle creates an empty entry immediately; use a staged import when a new name must appear only at completion. Lookup without create reports missing; optional lookup maps that to null. entries yields names and handles, lazily/pagewise for remote mounts. |
| FileHandle | getFile() returns a read-only snapshot with size, text() and range/stream access. createWritable() stages replacement; write, seek, truncate and close publish one revision. abort drops the stage. TS can request a Blob where needed. Wren receives a managed reader and Bytes. |
| Progressive writes | openAppend() returns a writer whose append(bytes) acknowledges a durable, visible new prefix. close releases ownership; abandoning a download retains its last acknowledged prefix. A separate buffered writer for POSIX-style callers publishes at flush/close. |
| Direct access | An unversioned volume can grant a worker scoped native file/directory handles, including createSyncAccessHandle() where supported. Range read/write/truncate are immediate working-state operations; flush is a byte durability boundary. The owner provides asynchronous RPC when handle sharing is unavailable. Protected files offer read-only generation leases and mediated writes. A direct write lease never bypasses History for protected content. |

The worker serializes mutation by entry ID. Permit concurrent readers and one managed writer per stream; staging captures its base head, close rejects a conflicting replacement rather than silently overwriting another editor's save. Rename leaves a managed writer attached to its ID. Delete/replacement invalidates its pending publication. Stable snapshots pin a revision until the caller releases it, the app/worker exits or the returned Blob owns a copy. Chrome's native File became unreadable after replacement in the experiment; return a real immutable generation or materialize a Blob for compatibility. Closing the profile drains/fails writers, ends sessions and closes SQLite and native leases before releasing the existing #2568 Web Lock.

Keep these concerns outside byte and directory handles:

- **Identity and metadata.** Bookmarks serialize volume identity and persistent entry ID where a mount supports it. Resolving a missing bookmark reports absence. Annotations supplies type, creator, icon, placement, aliases and Trash metadata. A document save may commit content, metadata changes and fork changes in one edit; a separate metadata call after close cannot implement that guarantee.
- **History and forks.** History.for(file) lists, pins, restores and starts/ends sessions. Streams.for(file) opens named forks. Special metadata and optional forks do not belong in every byte-read result.
- **Mounts, copying and events.** Volumes owns mount, eject, permissions, capacity and external grants. copy(), moveToTrash() and restore() are policies above handles. Watch.for(directory) reports committed changes with IDs and paths for existing listeners.
- **Batch reads.** Keep readTexts(pathsOrHandles) as a bulk convenience. Group by volume and dispatch one worker call per group, preserving request order, duplicate entries and nulls. A loop over getFile().text() would regress the Tasks workload.

### Caller audit and migration

At 87d5faff08, a textual scan of non-test, non-generated TypeScript under apps, sdk and shell found **82 app files across 43 apps**, 27 SDK files and 25 shell files with an explicit static/dynamic import ending in system/files.ts. Counts include type imports, omit relative shortcuts and indirect adapters, and measure source touch points rather than person-days. A direct Wren import scan of .wap, .wrench and .wren under those roots found Tasks and lib/store.wren. User programs and fixture projects enlarge the compatibility surface; they cannot be enumerated from first-party source.

| Consumer | Migration and cost |
|---|---|
| Tasks and Wren Store | Tasks lists a folder, bulk reads JSON, watches changes and edits/deletes by inode. Store watches a path and writes a whole JSON document. Keep the bulk path and small path conveniences; change stored slots to handles/bookmarks. Low for Store, moderate for Tasks, high compatibility cost for installed user scripts. [Tasks](../apps/tasks/tasks.wap) · [Store](../sdk/lib/store.wren) |
| Calendar, Stickies, Filer, Wrench | Calendar stores stable inode IDs. Stickies patches metadata without changing bytes. Wrench keeps named checkpoints. Separate byte saves, metadata and history; support one atomic combined edit where callers write typed records. Filer still needs paths, aliases, Trash, drag/copy, metadata and mount events. Moderate to high integration cost. [Calendar](../apps/calendar/store.ts) · [Stickies](../apps/stickies/store.ts) · [Wrench](../apps/wrench/index.ts) |
| Linux, Machines, sync and range readers | Machines downloads already use progressive writers. 9P needs buffered flush/close and offsets; disk snapshots need coherent generation publication. Keep resumable prefix semantics; make replace-on-close opt-in at each compatible call site. High cost, verify interruption and handoff. [Machines](../apps/machines/image-store.ts) · [9P](../sdk/system/files/internal/ninep-vfs.ts) |
| Executor, Basilisk II, AppleTalk | A resource fork has its own bytes and is part of a document version. Route fork reads through Streams, preserve missing vs empty and main/fork snapshot coupling. [Executor](../apps/executor/index.ts) · [AppleTalk](../sdk/system/appletalk/internal/volumes.ts) |
| Native and virtual hosts | Adapt the native SQLite/host-file backends to the same managed contract. External host directories cannot promise recoverable history for writes by other processes. Static /Apps and ISO mounts provide read handles and reject staged writes. Neighbors advertises actual remote capabilities; disconnection invalidates handles and can make a commit outcome unknown. Never turn an unacknowledged network write into local success. Existing path-only adapters can support read-only handles initially; persistent identity and atomic replace require backend support. [Native SQLite adapter](../sdk/system/files/internal/backends/sqlite-user-fs.ts) · [Real-file adapter](../sdk/system/files/internal/real-file-system.ts) |

**TypeScript, existing whole-record save → proposed handle save.** The edit options below are Yore metadata; a native OPFS writable is sufficient only on an unprotected raw volume.

```ts
await Files.write(path, { type: "task", creator: "tasks", body: json });

// Keep this handle, or resolve its bookmark across launches.
const file = await directory.getFileHandle(name, { create: true });
const save = await file.createWritable({ metadata: { type: "task", creator: "tasks" } });
await save.write(json);
await save.close();
```

**Wren, path conveniences and directory handles.** File operations suspend the calling fiber as they do today. Keep UTF-8 and Bytes conversions explicit. Existing scripts may continue using the compatibility facade during rollout.

```wren
var text = Files.readText(path)
Files.writeText(path, edited)

// Proposed handle spelling.
var file = directory.getFileHandle("contacts.json", {"create": true})
var text = file.getFile().text()
var save = file.createWritable()
save.write(edited)
save.close()
```

A download that currently calls `Files.openWrite(path, {append: true})` maps to `file.openAppend()`, followed by awaited `append(bytes)` calls. Switching that caller to `createWritable()` would lose resume progress on interruption. Distinct names also retire the overloaded abort behavior whereby the current FileWriter.abort() persists buffered data.

**What can actually go.** After existing TS, generated Wren bindings and user-project compatibility are addressed, collapse paired path/by-ID operations into handle operations plus one path resolver and one bookmark resolver. Rename and move already share a primitive. Retire storage-shaped body/blob/blobs inputs, Blob-array reconstruction and the old browser IDB schema, transactions and packing queue at cutover. Hide chunking and URL minting behind readers and media adapters. Keep the virtual mount router, ordered batching, quota reporting, watch delivery, Trash, permissions, document metadata, retention and native host adapters; handles alone do not provide those services. Preserve legacy Wren facades until an explicit language compatibility decision, including load/save of old .wrench projects.

## Guest generations and raw files

Keep Linux MMU/no-MMU and each Machines VM separate. The current Linux journal already publishes frame metadata after its chunks; Machines stores overlays, RAM snapshots and NVRAM under separate VFS paths. A raw working disk may update in place between checkpoints. At a save point, quiesce the guest, drain writers, record RAM/device state and changed disk extents, flush all new generations, then publish one compatible manifest. Resume only after the completed generation is visible. If capture spans a resumed guest, create a new working overlay first. A crash before manifest publication boots the previous complete generation; there is no promise to retain unsaved RAM. A guest fsync promised as recoverable across restart must publish the corresponding disk map, even between full machine saves. A direct-sector flush alone cannot promise atomic RAM/disk recovery. Measure actual engines before changing their current save contracts. [Linux state store](../sdk/lib/linux/internal/linux-store.ts) · [Machines store](../apps/machines/store.ts)

## Decisions and release conditions

1. **Approve managed directory/file handles plus raw unversioned volumes.** Approve the changed behaviors separately: a managed writer follows rename, a stale staged save reports a conflict, a displaced destination can be recovered for a retention window, and path convenience APIs can eventually leave the core. Today the progressive writer closes over a path and a later save can recreate that name. Decide the Wren compatibility period before removing any old spelling.
2. **Approve automatic pre-edit history with explicit pins.** Ordinary Home documents get it automatically through every supported mutation path, including progressive edits to an existing document. Raw working disks and unpublished transfer staging are separate storage classes. A downloader can retain a resumable prefix there, then publish a completed import or replacement through History. Preserve the existing visible-partial-download option for callers that rely on it. Moving capture from session open to first edit is a user-visible change; inspect and test the session history UI before rollout.
3. **Qualify the backend.** Probe private mode, Safari and Firefox, full origin-quota failure and restricted handles; fail before acknowledging a durable write if OPFS is unavailable. Chrome Incognito lost its marker across sessions. Shared read-only and unsafe-write handles each worked in like-mode pairs, but mixing the modes failed. Route incompatible combinations through the owner. Use SQLite preserveOnInitFailure and avoid clearing an existing pool. The measured SQLite page limit returned SQLITE_FULL without publishing a partial transaction; actual origin exhaustion remains a release test.
4. **Prove contracts before cutover.** Cover killed writer before/after every publication boundary, temp rename-over, conflicts, recursive delete and Trash, old/new fork bytes, pins during pruning, handoff, export/restore, guest resume and canceled downloads. Verify both native and mediated range access; time full guest workloads and a large directory with version metadata. Keep the issue's explicit clean-break decision for old browser profiles separate from source/API compatibility. No production cutover is part of this proposal.
