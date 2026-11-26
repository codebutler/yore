# Real Files and Native Panels Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A standalone app reads and writes real Mac files at real paths through the unchanged public Files API, and picks them with native NSOpenPanel/NSSavePanel.

**Architecture:** A second `FileSystemHost`, `RealFileSystem`, implements the Files contract directly over a platform seam (`RealFileOperations`, a Bun `node:fs` implementation) with no mount table, no inode database and no version ledger. File ids are the real `(device, inode)`, so rename-following survives Finder moves; `pathFor` resolves them through macOS's `/.vol/<dev>/<ino>`. Native panels and Move to Trash are new `ys_host_*` exports in `metal.mm`, started and polled like the existing print sheet, reached through a `FilePanelHost` seam that the dialog service uses when bound. The standalone composition binds both; the browser and the full desktop bind neither and keep the Yore VFS and Yore dialogs.

**Tech Stack:** TypeScript (strict), Bun (`node:fs`), Objective-C++ (`sdk/platform/native/skia/metal.mm`), Bun FFI and the scriptc static symbol table.

**Spec:** `docs/superpowers/specs/2026-11-24-standalone-apps-design.md` (Goals 5, 7, 8; plan 3 of 6).

**Depends on:** plan 1 (`folder`, `appDataFolder` on `FileSystemHost`); plan 2 (platform roots: the macOS root and the seam registry these bindings are entered in).

## Global Constraints

- No Yore VFS in a standalone app: no `createVfsInstance`, no `createCatalogVfs`, no SQLite user FS.
- Real paths: what `folder()`/`appDataFolder()` and the panels return are real absolute macOS paths.
- Host answers: home `~`; documents/desktop/music/movies/pictures `~/Documents` … `~/Pictures`; games `~/Documents/Games`; trash `~/.Trash`; shared, site, sync → `ENOTSUP`; app data `~/Library/Application Support/Yore/<id>`.
- Unsupported operations throw `YoreError(…, "ENOTSUP")`: versions, sessions, checkpoints, labels, mounts/unmount/eject, aliases, shared-path queries answer `false`.
- Drafts keep working (spec Goal 8) in `<appDataFolder(app)>/Drafts`.
- AppKit runs on the main thread with Bun (`mainBoundary`, `abi.h:55`): never `runModal`; start a sheet and poll, as `ys_host_print_pdf`/`ys_host_print_status` do.
- Layering (`.claude/rules/platform-layering.md`): the seam contracts live in `sdk/platform/`; `sdk/system` consumes them; nothing in `sdk/system` imports `node:fs` or `renderer/dom`.
- No app-specific branches anywhere in this work.

## Review Focus

1. **A note-type write.** Apps write `{ type: "note", body }` and `{ type: "image", … }` records; on real files they must become the bytes a Mac app expects (UTF-8 text; image bytes), and reading them back must give the app what it wrote. Task 2 tests a note round trip through `writeText`/`readText` and `write({type:"note"})`/`read`.
2. **A document moved in Finder while open.** The open window must follow the new path (title, save target) and keep saving there. Task 3 tests it with a real rename on disk.
3. **Saving over a file that changed on disk.** `writeById` to a file another app rewrote must write the new content (no stale cache) and emit a change. Task 3 tests it.
4. **Cancel in a native panel.** Cancel resolves the dialog with `null` (or `[]` for multi) exactly as the Yore picker does, and a second panel can open afterwards. Task 4 tests the state machine with a fake native.
5. **History on a real file.** The History panel and Revert to ▸ show as unavailable, and `beginSessionById`'s `ENOTSUP` does not block opening. Task 5 checks it in the running app.

---

### Task 1: The real-file seam and its Bun implementation

**Files:**
- Create: `sdk/platform/real-files.ts` (contract + `bindRealFileOperations`), `sdk/platform/native/real-files.ts` (Bun implementation), `sdk/platform/native/macos/inode-path.ts`, `sdk/platform/native/real-files.test.ts`

**Interfaces:**
- Produces, in `sdk/platform/real-files.ts`:
  ```ts
  export interface RealStat { readonly kind: "file" | "directory"; readonly size: number; readonly modifiedAt: number; readonly device: number; readonly inode: number; }
  export interface RealFileOperations {
    stat(path: string): Promise<RealStat | null>;
    list(path: string): Promise<{ name: string; stat: RealStat }[]>;
    read(path: string): Promise<Uint8Array>;
    write(path: string, bytes: Uint8Array): Promise<void>;     // atomic: temp file + rename in the same directory
    append(path: string, bytes: Uint8Array): Promise<void>;
    mkdir(path: string, recursive: boolean): Promise<void>;
    move(from: string, to: string): Promise<void>;
    copy(from: string, to: string): Promise<void>;
    remove(path: string): Promise<void>;                        // file or empty directory
    pathOfInode(device: number, inode: number): Promise<string | null>; // realpath("/.vol/<dev>/<ino>")
    isWritable(path: string): Promise<boolean>;
    homeDirectory(): string;
    watch(path: string, onChange: (path: string) => void): () => void; // recursive (FSEvents)
  }
  export function bindRealFileOperations(ops: RealFileOperations): () => void;
  export function realFileOperations(): RealFileOperations;  // throws "Real file operations are not bound" when unbound
  ```
- Produces: `export function bunRealFileOperations(inodePath: (device: number, inode: number) => Promise<string | null>): RealFileOperations` in `sdk/platform/native/real-files.ts` (portable `node:fs`), and `export function macInodePath(device: number, inode: number): Promise<string | null>` in `sdk/platform/native/macos/inode-path.ts` (`realpath("/.vol/<dev>/<ino>")`). The macOS root composes them; `RealFileOperations`, `FilePanelHost` and the Files backend enter `shell/platforms/seams.ts`.

- [ ] **Step 1: Write the failing tests** in `real-files.test.ts` against a `mkdtemp` directory: write then read round-trips bytes; `write` over an existing file leaves no temp file in the directory; `stat` gives `kind`, `size` and a non-zero `inode`; after `move(a, b)`, `pathOfInode(stat(b).device, stat(b).inode)` is `b`'s realpath (skip on non-darwin); `remove` of a missing path rejects with `ENOENT`; `watch` reports a change to a file written inside the watched directory (await the callback, 2 s limit).
- [ ] **Step 2: Run** `bun test sdk/platform/native/real-files.test.ts` — FAIL.
- [ ] **Step 3: Implement** with `node:fs/promises` (`fs.watch(path, { recursive: true })` for `watch`).
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(platform): real file operations seam with a Bun implementation`.

### Task 2: `RealFileSystem`, the Files contract over real files

**Files:**
- Create: `sdk/system/files/internal/real-file-system.ts`, `sdk/system/files/internal/real-file-system.test.ts`

**Interfaces:**
- Consumes: Task 1's `RealFileOperations`; plan 1's `FolderName`.
- Produces: `export function createRealFileSystem(options: { ops: RealFileOperations; appDataRoot: string }): FileSystemHost` (`appDataRoot` is `~/Library/Application Support/Yore`).
- Ids: `real:<device>:<inode>`. `statById`/`readById`/`writeById`/`patchById`/`removeById`/`renameById`/`pathFor` resolve through `ops.pathOfInode`.
- Records: a directory is `{ type: "folder" }`; a file is `{ type: "file", mime: mimeForName(name), size, modifiedAt }` (`mimeForName` from `sdk/system/files/internal/mime.ts`). A write of `note` writes `body` as UTF-8; `image`/`file` write their Blob/data-URL/bytes (reuse `contentBlob` from `backends/host-fs.ts` by moving it to a shared internal module). `openWrite` appends through `ops.append`.
- `moveToTrash(path)` calls the `FilePanelHost.trash` of Task 4 when bound and otherwise throws `ENOTSUP`; `emptyTrash` and `restoreFromTrash` throw `ENOTSUP` (Finder owns the Trash).

- [ ] **Step 1: Write the failing tests** (real temp dir as `HOME` via a fake `homeDirectory()`): `folder("documents")` is `<home>/Documents`; `folder("shared")` throws `ENOTSUP`; `appDataFolder("text")` is `<root>/text`; `writeText(p, "hé")` then `readText(p)` is `"hé"` and the file holds the UTF-8 bytes; `write(p, { type: "note", body: "x" })` then `read(p)` gives `type: "file"`, `mime: "text/plain"` for `.txt`; `list` sorts as the VFS does; `uniqueName` returns `"a 2.txt"` when `a.txt` exists; `listVersionsById` throws `ENOTSUP`; `isSharedPath` is `false`.
- [ ] **Step 2: Run** `bun test sdk/system/files/internal/real-file-system.test.ts` — FAIL.
- [ ] **Step 3: Implement** `createRealFileSystem`.
- [ ] **Step 4: Run** — PASS; also bind it with `bindFileSystem` and run the public-API checks from `files-binding.test.ts` that do not involve versions or mounts against it (parametrize that file's shared cases over both backends).
- [ ] **Step 5: Commit** `feat(files): a real-filesystem backend for standalone apps`.

### Task 3: Watching and following real files

**Files:**
- Modify: `sdk/system/files/internal/real-file-system.ts`, its test

**Interfaces:** `watch(prefix, fn)` starts one `ops.watch` per prefix (shared, disposed with the last listener) and turns each changed path into `{ path, id }` for a content change, `{ kind: "remove", id }` when the path is gone and the inode has no path, and `{ kind: "move", from, to, id }` when `pathOfInode` finds the inode elsewhere. Every mutation made through the backend emits the same events synchronously after it completes.

- [ ] **Step 1: Write the failing tests:** an open-document flow — `followById(id, { onPath, onGone })` (`sdk/system/files/follow.ts`) on a file, then `fs.renameSync` on disk → `onPath` called with the new path within 2 s; `fs.unlinkSync` → `onGone`; an external rewrite → a change event with the same id, and `readById` returns the new bytes.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(files): real files follow Finder renames and outside edits`.

### Task 4: Native Open/Save panels and Move to Trash

**Files:**
- Create: `sdk/platform/file-panels.ts` (contract + bind), `sdk/platform/native/macos/file-panels.h`, `sdk/platform/native/macos/file-panels.mm`, `sdk/system/dialog/internal/native-panels.test.ts`
- Modify: `sdk/platform/native/skia/metal.mm` (exports beside `ys_host_print_pdf`, ~line 1423), `sdk/platform/native/skia/abi.ts` (descriptors beside print, ~296), `sdk/platform/native/skia/objects.ts` (wrappers beside `printPdf`, ~1747), `scripts/native/scriptc/skia/symbols.ts`, `scripts/native/build-skia-ffi.mjs` (new source file), `sdk/system/dialog/internal/file-picker.ts` (`openFileDialog`, `openFilesDialog`, `saveFileDialog`, `openFolderDialog`, `pickPath`)

**Interfaces:**
- Native exports (each `mainBoundary`, start-then-poll like print):
  `ys_host_file_panel_open(handle, const char* json) -> int` starts an NSOpenPanel or NSSavePanel as a sheet on the window `handle` (or app-modal-less when 0); json `{ mode: "file"|"files"|"directory"|"save", title, message, startPath, defaultName, types: string[] }`;
  `ys_host_file_panel_status(char* out, int cap) -> int` returns 0 pending, 1 done (out = JSON `{"paths":[...]}`), 2 cancelled, <0 error;
  `ys_host_trash(const char* path, char* out, int cap) -> int` (`NSFileManager trashItemAtURL:resultingItemURL:`; out = the item's path in the Trash).
- `sdk/platform/file-panels.ts`:
  ```ts
  export interface FilePanelRequest { readonly mode: "file" | "files" | "directory" | "save"; readonly title?: string; readonly message?: string; readonly startPath?: string; readonly defaultName?: string; readonly types?: readonly string[]; readonly parent?: number | null; }
  export interface FilePanelHost { pick(request: FilePanelRequest, signal?: AbortSignal): Promise<string[] | null>; trash(path: string): Promise<string>; }
  export function bindFilePanelHost(host: FilePanelHost): () => void;
  export function filePanelHost(): FilePanelHost | null;
  ```
  `pick` polls `ys_host_file_panel_status` every 50 ms; an abort cancels the sheet. `parent` is the native window handle the window host (plan 4) supplies for a `Window`; until plan 3, `null`.
- Dialog routing: when `filePanelHost()` is non-null, the five functions build a `FilePanelRequest` from their options (`kinds`/`fileAccept`/`accept` → `types` as extensions/UTIs; `folder`/`startPath` → `startPath`; `name`/`defaultName` → `defaultName`) and return its answer in their existing shapes (`null` on cancel; `[]` for `openFilesDialog` cancel). The YoreOS root keeps binding the Yore picker as its `FilePanelHost` (plan 2); the macOS root binds `createNativeFilePanelHost`. Add both to `shell/platforms/seams.ts`.

- [ ] **Step 1: Write the failing tests** in `native-panels.test.ts` with a fake `FilePanelHost`: `saveFileDialog({ name: "a.txt", folder: "/x" })` sends `{ mode: "save", defaultName: "a.txt", startPath: "/x" }` and returns the fake's path; a cancel returns `null`; `openFilesDialog` cancel returns `[]`; with the Yore picker host bound, the Yore picker runs (assert via the existing picker test hook); with none bound, the dialogs throw "File panels are not bound"; two sequential picks both resolve.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** the native panel code, exports, descriptors, wrappers, symbol entries, the TS host over them (`createNativeFilePanelHost(native)` in `sdk/platform/native/macos/file-panels.ts`), and the dialog routing.
- [ ] **Step 4: Run** the test, `bun test sdk/system/dialog`, and rebuild the FFI library (`bun scripts/native/build-skia-ffi.mjs …`); a small Bun script calling `createNativeFilePanelHost(native).pick({ mode: "save", defaultName: "probe.txt" })` shows the macOS Save panel (manual, screenshot).
- [ ] **Step 5: Commit** `feat(native): Open/Save panels and Move to Trash`.

### Task 5: The standalone app on real files

**Files:**
- Modify: `shell/platforms/macos-app/presentation.ts` (drop `createCatalogVfs`/`openUserFs`; bind `createRealFileSystem` and `createNativeFilePanelHost`), `shell/platforms/macos-app/session.ts` (no `files.init`/VFS), `shell/platforms/macos-app/launch.ts` (no SQLite user FS; binds `bunRealFileOperations`), the package description in `scripts/native/scriptc/standalone/package.ts` if it lists the catalog for files
- Modify: the Wrench app provider path the standalone launcher uses, so a packaged `.wap` is read from the package's resources (`readAsset`) instead of `/Apps` (spec "Builder calls")
- Modify: the History panel host (`sdk/system/documents/internal/document-history.ts`) and the `doc.revert` / Name This Version commands so an `ENOTSUP` from `listVersionsById` shows "Version history isn't available for this file" and disables the commands, instead of an error

- [ ] **Step 1: Write the failing test:** with `RealFileSystem` bound, the document history host reports `unavailable` for a document and `doc.revert` is disabled (extend the existing document-history test).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** the composition change and the unavailable state.
- [ ] **Step 4: Run** the test; build standalone Calc (a Wrench package) and check `7 − 2 =` shows 5; build a standalone Text (`bun scripts/native/scriptc/standalone/build-app.ts text <out>`), launch it, type, Move… to `~/Documents/standalone-check.txt` through the native panel, quit, check the file's bytes with `cat`, rename it in Finder while it is reopened and confirm the title follows. Screenshots of the panel, the History "unavailable" state and the title after the rename.
- [ ] **Step 5: Commit** `feat(standalone): real files and native panels in packaged apps`.
