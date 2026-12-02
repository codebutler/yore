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
  delete, null once closed; a folder is not held. Each runtime holds through its
  production opener: `openHeld` (`real-files.ts`, synchronous) under ScriptC,
  `bunOpenHeld` (`real-file-holds.ts`, on Bun's thread pool) under Bun. Both open
  `O_RDONLY | O_NONBLOCK` and keep the descriptor only when `fstat` on it says a
  regular file.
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

**FIFOs:** `--run` then makes a FIFO and has each runtime open it to hold it (mode
`fifo`, 20 s limit). Both openers must return at once with nothing held. A blocking open
of a FIFO waits for a writer forever.

Build and run with ScriptC 0.4.17, the compiler packaged builds use. It is
`integrate-upstream-0.4.17` at `02b0d6a44d220c9b9ac4d8ea751dba81bda6bad2` in
`codebutler/scriptc`, built the way `calc/README.md` builds its compiler (macOS arm64,
Homebrew `llvm@22`, Node 24 or later, pnpm 11.1.3; without a global pnpm,
`bunx pnpm@11.1.3` in its place works). From the repository root:

```sh
work=$(mktemp -d)
compiler="$work/scriptc-src"
export LLVM_BIN="$(brew --prefix llvm@22)/bin"
export PATH="$LLVM_BIN:$PATH"
git clone --branch integrate-upstream-0.4.17 https://github.com/codebutler/scriptc.git "$compiler"
git -C "$compiler" checkout --detach 02b0d6a44d220c9b9ac4d8ea751dba81bda6bad2
(
  cd "$compiler" &&
  pnpm install --frozen-lockfile &&
  pnpm --filter @scriptc/compiler run build &&
  pnpm --filter scriptc run build &&
  CC="$LLVM_BIN/clang" node packages/runtime-darwin-arm64/scripts/build.mjs &&
  node packages/llvm-darwin-arm64/scripts/build.mjs
)
printf '#!/bin/sh\nexec node "%s/packages/cli/dist/main.js" "$@"\n' "$compiler" > "$work/scriptc"
chmod +x "$work/scriptc"
SCRIPTC="$work/scriptc" node scripts/native/scriptc/probes/real-files/build.mjs "$work/real-files" --run
```

`$SCRIPTC` overrides the pinned toolchain here as in `standalone/build.ts`. The pinned
`SCRIPTC_REF` cannot build the probe (below), so `bun scripts/native/scriptc/probes/run.mjs
real-files` passes only with `$SCRIPTC` set.

## Results: macOS arm64, 2026-12-02

- **ScriptC 0.4.17** (`02b0d6a44d`, above): a fresh clone built with the steps above
  (Node 26.13.1, `bunx pnpm@11.1.3`; 184 s) builds the probe and passes `--run`. The
  executable links only `/usr/lib/libsqlite3.dylib` and `libSystem`. Its output is
  identical to Bun 1.4.2's, the cross-runtime pass agrees in both directions, and
  neither runtime blocks on or holds a FIFO.
- **The pinned probe toolchain** (`SCRIPTC_REF` `e4723960`) refuses the backend at type
  checking: `BlobPart` is undeclared in `open-write.ts` and `vfs-instance.ts`.
- **Lowering fixes this probe required** in the shared code. The packaged app imports the
  same modules, which did not compile with 0.4.17 before these changes:
  - generic functions nested in a closure (`inOrder`, `atIdPath`, and the records'
    `guard`) are hoisted to top level;
  - `fs.watch` is wrapped in one concrete signature with literal options, and returns a
    record rather than an `FSWatcher`;
  - `fs.promises.mkdir` is called with a literal `recursive`;
  - a file is opened to hold it with `openSync` and numeric flags, because ScriptC's
    `fs/promises` `open` takes only string flags. A Bun host keeps an async open
    (`bunOpenHeld`).
- **Not covered: the packaged launcher** (`shell/platforms/macos-app/launch.ts`) itself.
  No packaged app was built because the generated packaged Text entry does not compile.
  With 0.4.17 it reaches the compile phase and fails with 578 errors in 94 files. 96% of
  its 96,575 statements lower. None is in the real-file backend, its records or the
  native bindings, but 86 are in `vfs-instance.ts`, the Files service above them
  (`Promise.finally`, `then` as a value, nested generic functions). On `main` it
  stops earlier, at preflight, on three `MessageEvent<unknown>` annotations this branch
  removes. The pinned toolchain stops at preflight on DOM names (`pdf-export.ts`,
  `webrtc-host.ts`, the bundled `bidi-worker.mjs`). The graphics inputs are not what
  stopped it: a verified Skia cache for the pinned `e2def78f` and a static SDL 3.4.16
  were on hand. A shared SDL and Yoga would still have to be built
  (`calc/README.md`).
