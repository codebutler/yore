# real-files

The packaged macOS app's file stack, compiled with ScriptC and run against
Bun on disposable files (#2558). Both runtimes must print `expected.txt`.

Coverage:
- **Yore attributes** through `scripts/native/scriptc/real-files.ts`, the static C shim
  `real-files/real-files.c` over macOS's `getxattr` family. The shim is behind
  the shared core `sdk/platform/native/real-file-attributes-core.ts`, which Bun's
  `bun:ffi` binding also uses. Checked: support probe, binary round trip,
  list, idempotent removal, `ENOENT`.
- **Held files** (`RealFileOperations.hold`): link count 1, 0 after an outside
  delete, null once closed; a folder is not held.
- **Held-file identity** on a volume without birth times: a save by id works while the
  file is held, and fails with `ENOENT` once the file is deleted outside the backend and
  another of the same length takes its path.
- **Inode paths** through the shim (`/.vol` plus `fcntl(F_GETPATH)`, opened `O_EVTONLY`).
  An unreadable file has no path on either runtime: `/.vol` refuses it with `EACCES`,
  and the answer is null, never an error. ScriptC's
  `realpath` does not resolve `/.vol`, so the Bun `realpath` route
  (`macInodePath`) cannot be used here.
- **The real-file backend** (`createRealFileSystem`) over the shared SQLite
  records (`real-file-records.ts` on `scripts/native/scriptc/sqlite.ts`). Checked:
  - saves keep the id, in this session and the next;
  - icons (`FileIcon`), on files and new folders;
  - an outside rename is followed;
  - a copy gets a new id and keeps the icon;
  - after another app's atomic save while no session ran, the old id names
    nothing and a stale save is refused;
  - a records-only session (a volume without attributes) agrees on ids and
    keeps the fields in the records.

**Cross-runtime:** `build.mjs --run` also has each runtime write a document and its
records in one folder. The other runtime reopens it, checks the id by path and by id, and
saves by it. The first runtime then sees that save under the same id. Ids carry birth
times to the microsecond, so this pass is what shows the two runtimes read the same
records the same way.

Build and run with the compiler packaged builds use (`$SCRIPTC`, as
`standalone/build.ts`), from the repository root:

```sh
SCRIPTC=/path/to/scriptc-cli node scripts/native/scriptc/probes/real-files/build.mjs /tmp/real-files --run
```

`bun scripts/native/scriptc/probes/run.mjs real-files` does the same, and uses the pinned
toolchain when `$SCRIPTC` is unset.

## Results: macOS arm64, 2026-12-02

- **ScriptC 0.4.17** (`codebutler/scriptc` integrate-0.4.17 `02b0d6a44d`, a local build
  outside this repository): builds. The executable links only `/usr/lib/libsqlite3.dylib`
  and `libSystem`. Its output is identical to Bun 1.4.2's, and the cross-runtime pass
  agrees in both directions.
- **The pinned probe toolchain** (`SCRIPTC_REF` `e4723960`) refuses the backend at type
  checking: `BlobPart` is undeclared in `open-write.ts` and `vfs-instance.ts`.
- **Lowering fixes this probe required** in the shared code. The packaged app imports the
  same modules, which did not compile with 0.4.17 before these changes:
  - generic functions nested in a closure (`inOrder`, `atIdPath`, and the records'
    `guard`) are hoisted to top level;
  - `fs.watch` is wrapped in one concrete signature with literal options, and returns a
    record rather than an `FSWatcher`;
  - `fs.promises.mkdir` is called with a literal `recursive`;
  - `open()` uses a string flag.
- **Not covered:** the packaged launcher (`shell/platforms/macos-app/launch.ts`) itself.
  A full packaged build also needs the static Skia/SDL/Yoga archives and an ICU runtime
  pack for the current head (`calc/README.md`), and none were available here.
