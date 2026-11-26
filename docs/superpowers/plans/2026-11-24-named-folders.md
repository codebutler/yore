# Named Folders Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace every hard-coded `/Home…` path above the Yore VFS with a Files API that asks the bound filesystem for a folder by meaning, so a second backend (the standalone host filesystem, plan 2) can answer with real Mac paths.

**Architecture:** `sdk/system/files.ts` gains `folder(name)` and `appDataFolder(id)`, routed through `fileOperation` to the bound `FileSystemHost` like every other Files call. The Yore VFS answers from one pure table (`vfs-folders.ts`). A new gate, `scripts/check-home-paths.mjs` (run by `bun run typecheck`), fails on any `/Home` literal outside the VFS backend; its delete-only ledger lists today's offenders and every later task empties part of it. The last task deletes the ledger.

**Tech Stack:** TypeScript (strict), Bun tests, the Wren bindings generator (`bun run build:wren-bindings`), oxlint/oxfmt.

**Spec:** `docs/superpowers/specs/2026-11-24-standalone-apps-design.md` (Goals 5, 6, 8; "Builder calls"). This is plan 1 of 6; the spec's "Plans" section lists the rest.

## Global Constraints

- No path mapping: nothing rewrites `/Home/...` into another place. Code asks for folders by meaning.
- App data lives at `/Home/Library/<app id>` on the VFS. No migration of existing profiles (pre-release).
- Named folders on the VFS: home `/Home`, documents `/Home/Documents`, desktop `/Home/Desktop`, music `/Home/Music`, movies `/Home/Movies`, pictures `/Home/Pictures`, games `/Home/Games`, trash `/Home/Trash`, shared `/Home/Shared`, site `/Home/Site`, sync `/Home/Sync`.
- Drafts live in `<appDataFolder(app id)>/Drafts` (spec Goal 8), keyed by app id, not app label.
- Whole-filesystem uses (Machines' 9p share, DOSBox mounts, pickers rooted at home) use `folder("home")`; Wine `Z:` keeps the VFS root `/` (it was never a `/Home` literal).
- Scope: `apps/`, `sdk/`, `shell/` source, `.wap`/`.wren`/`.wrench` samples, and JSDoc examples. Tests may keep VFS fixture paths. `sdk/system/files/internal/**` is the VFS backend and defines `/Home`; it is exempt.
- No branch on app id or title in any shared layer (CLAUDE.md).
- All four gates before every commit that ends a task: `bun run lint && bun run format:check && bun run typecheck` plus the task's targeted `bun test` files (no full local `bun test`; CI runs it).

## Review Focus

1. **A data folder an app reads before writing.** Apps that list or read their data folder on first launch (Stickies, Calendar, Mail) must treat a missing `/Home/Library/<id>` as empty, not crash. Task 5 adds a first-launch test for Stickies.
2. **Two apps sharing one old folder.** `/Home/Library/Wrench` and `/Home/Documents/Wrench` are used by Wrench and by services that read Wrench projects; after renaming to `wrench`, every reader must use the same lookup. Task 5's grep check covers it.
3. **The Trash.** `TRASH` constants exist in `files.ts`, `browser-file-operations.ts`, `vfs-instance.ts` and two shell files; Filer's trash view, Properties and Restore must still agree. Task 3 tests Move to Trash → Restore through the public API.
4. **An invalid app id.** `appDataFolder("")`, `"../x"` and `"a/b"` must throw `EINVAL`, never produce `/Home/Library/` or escape it. Task 1 pins it.
5. **Wren programs.** Wren scripts and Help examples that wrote to `/Home/Documents` must still run in the Help examples test (`apps/help/wren-examples.test.ts`), whose fake desktop needs the new members stubbed. Task 1 and Task 7.

---

### Task 1: The folder API and the VFS answers

**Files:**
- Create: `sdk/system/files/internal/vfs-folders.ts`, `sdk/system/files/internal/vfs-folders.test.ts`
- Modify: `sdk/system/files.ts` (new exports beside `pathFor`), `sdk/system/files/internal/vfs-instance.ts` (`VfsInstance`, `AppVfs`, `applicationVfs`), `apps/help/wren-examples.test.ts` (stub), generated Wren bindings and `docs/wren/SIGNATURES.md` (regenerated)

**Interfaces:**
- Produces (public, `sdk/system/files.ts`, generated into Wren `Files`):
  - `export type FolderName = "home" | "documents" | "desktop" | "music" | "movies" | "pictures" | "games" | "trash" | "shared" | "site" | "sync";`
  - `export function folder(name: FolderName): string` — throws `ENOTSUP` when the bound filesystem has no such folder.
  - `export function appDataFolder(id: string): string` — throws `EINVAL` for an id that is empty, `.`/`..`, or contains `/`.
- Produces (internal): `vfsFolder(name: FolderName): string` and `vfsAppDataFolder(id: string): string` in `vfs-folders.ts`; `folder` and `appDataFolder` methods on `VfsInstance`/`AppVfs`, implemented by those.

- [ ] **Step 1: Write the failing tests** in `vfs-folders.test.ts`:

```ts
test("every named folder has its VFS path", () => {
  expect(vfsFolder("home")).toBe("/Home");
  expect(vfsFolder("documents")).toBe("/Home/Documents");
  expect(vfsFolder("trash")).toBe("/Home/Trash");
  expect(vfsFolder("games")).toBe("/Home/Games");
});
test("an app's data folder is its id under the Library", () => {
  expect(vfsAppDataFolder("stickies")).toBe("/Home/Library/stickies");
});
test("an id that is not one path segment is refused", () => {
  for (const id of ["", ".", "..", "a/b", "../x"])
    expect(() => vfsAppDataFolder(id)).toThrow(/EINVAL/);
});
```

Add to the same file a test that binds a VFS instance (`bindFileSystem` over the existing test VFS helper) and checks `folder("music")` / `appDataFolder("mail")` from `sdk/system/files.ts` return `/Home/Music` / `/Home/Library/mail`, and that a `FileSystemHost` without `folder` makes `folder("home")` throw `ENOTSUP`.

- [ ] **Step 2: Run** `bun test sdk/system/files/internal/vfs-folders.test.ts` — expect FAIL (module missing).
- [ ] **Step 3: Implement** the table in `vfs-folders.ts` (errors as `YoreError(message, "EINVAL")` from `sdk/std/errors.ts`), the two `VfsInstance`/`AppVfs` methods, and the public functions in `files.ts` via `fileOperation("folder")` / `fileOperation("appDataFolder")`. JSDoc each public member with a one-line description and a ```wren and a ```ts `@example` that use the folder (e.g. write `hello.txt` into `Files.folder("documents")`).
- [ ] **Step 4: Run** the test — expect PASS. Then `bun run build:wren-bindings`, stub `folder`/`appDataFolder` in the Help examples' `stub(Files, …)` (`apps/help/wren-examples.test.ts`, around line 303) to return the VFS answers, and run `bun test apps/help/wren-examples.test.ts apps/help/ts-examples.test.ts sdk/wren/declarations.test.ts` — expect PASS.
- [ ] **Step 5: Commit** `feat(files): ask the filesystem for named folders` (stage the new files, `files.ts`, `vfs-instance.ts`, the Help test, `sdk/wren/generated/`, `docs/wren/SIGNATURES.md`, `docs/wren/declarations/`).

### Task 2: The `/Home` gate with a delete-only ledger

**Files:**
- Create: `scripts/check-home-paths.mjs`, `scripts/check-home-paths.test.ts`, `scripts/check-home-paths.ledger.json`
- Modify: `scripts/typecheck.mjs` (run the gate next to `check-titlebar-menus.mjs`), `package.json` `test` script (add `scripts/check-home-paths.test.ts`)

**Interfaces:**
- Produces: `export function findHomePaths(source: string): { line: number; text: string }[]` — every `"/Home`, `'/Home` or `` `/Home `` occurrence (code or comment), one hit per line.
- The CLI scans `apps/`, `sdk/`, `shell/` for `*.ts`, `*.tsx`, `*.wap`, `*.wren`, `*.wrench`, skipping `*.test.ts`, `sdk/wren/generated/**`, `docs/wren/**` and `sdk/system/files/internal/**`. A file with hits that is not in the ledger fails, naming file and line and pointing at `folder()`/`appDataFolder()`. A ledger entry whose file has no hits fails too ("delete it from the ledger"), so the ledger only shrinks.

- [ ] **Step 1: Write the failing test** `scripts/check-home-paths.test.ts`: `findHomePaths` reports lines 1 and 3 for `['const a = "/Home/Documents";', 'const b = folder("documents");', "// see `/Home/Trash`"].join("\n")`, and nothing for `'const p = `${folder("home")}/x`;'`.
- [ ] **Step 2: Run** `bun test scripts/check-home-paths.test.ts` — expect FAIL.
- [ ] **Step 3: Implement** the finder and CLI; generate the ledger with the current offenders (`bun scripts/check-home-paths.mjs --write-ledger`, an option that only exists to seed it and refuses to add files once the ledger exists).
- [ ] **Step 4: Run** the test and `bun scripts/check-home-paths.mjs` — both PASS; `bun run typecheck` prints the gate's line.
- [ ] **Step 5: Commit** `chore(files): gate hard-coded /Home paths`.

### Task 3: Documents, dialogs, the Trash and the shell

**Files (each loses its ledger entry):**
- Modify: `sdk/system/documents/model.ts` (`DOCUMENT_LIBRARY_ROOT`, `draftsDir`), `sdk/system/documents.ts` (`DOCUMENTS_ROOT`, line ~1205, and draft callers), `sdk/system/documents/internal/*`, `sdk/system/dialog.ts` and `sdk/system/dialog/**` start folders, `sdk/system/files.ts` (`TRASH` export removed; `uniqueName`/`moveToTrash` callers use `folder("trash")`), `shell/file-manager/*` (`TRASH_PREFIX` in `properties-window.ts:44`, `icon-menu.ts:84`), `shell/desktop/*`, `shell/taskbar/*`, `shell/*.ts`, every document app's `DocumentCfg` (Text, Page, Sheet, Brush, Burst, Slide and any other `document:` mount)
- Test: `sdk/system/documents/model.test.ts` (or the existing drafts test), a Trash round-trip test beside `sdk/system/files.ts`'s tests

**Interfaces:**
- Consumes: Task 1's `folder`, `appDataFolder`.
- Produces: `DocumentCfg.app: string` (the app id, required); `draftsDir(app: string): string` returning `${appDataFolder(app)}/Drafts`. The draft-restore scope keys by `app`, not `appLabel`.

- [ ] **Step 1: Write the failing tests:** `draftsDir("text")` is `/Home/Library/text/Drafts` under a bound VFS; a Trash round trip through the public API (`moveToTrash("/Home/Documents/a.txt")` lands under `folder("trash")`, `restoreFromTrash` puts it back) passes with no `TRASH` import.
- [ ] **Step 2: Run** them — FAIL.
- [ ] **Step 3: Convert** the listed files; remove the `TRASH` export and the shell `TRASH_PREFIX` constants (they read `folder("trash") + "/"`); add `app` to every document app's config.
- [ ] **Step 4: Run** the new tests, `bun test sdk/system/documents shell/file-manager`, and `bun scripts/check-home-paths.mjs` — PASS, with these files gone from the ledger. Browser check (agent-browser, `?user=x&saver=0&welcome=0`): open Text, type, close and reopen: the draft is restored from `/Home/Library/text/Drafts`; Move a file to Trash in Filer and Restore it. Screenshot both.
- [ ] **Step 5: Commit** `refactor(documents): drafts and trash by named folder`.

### Task 4: System services' data

**Files (each loses its ledger entry):** everything left under `sdk/` and `shell/` in the ledger, notably `sdk/system/mail/internal/store.ts` (`appDataFolder("mail")`), `sdk/system/sync/internal/protocol.ts` (`LIBRARY_ROOT` → `appDataFolder("sync")`, `DEFAULT_SYNC_ROOT` → `folder("sync")`), `sdk/system/web/config.ts` (`SITE_ROOT` → `folder("site")`, `PUBLIC_ROOT` → `${appDataFolder("web")}/Public`), `sdk/system/apps/installed-paths.ts` (`appDataFolder("apps")/Installed Apps`), `sdk/system/packages/internal/*` (discs at `${appDataFolder("packages")}/Discs`, `USER_WRITABLE_EXCEPTIONS` follows), `sdk/system/neighbors/**` (`HOME` → `folder("home")`, shares → `folder("shared")`), `sdk/system/scripting/internal/*`, `sdk/system/appletalk/internal/*`, `sdk/system/kernel/**` (WASI preopens → `folder("home")`), `sdk/lib/linux/internal/linux-store.ts` (`appDataFolder("linux")`), `sdk/lib/emulator/internal/*`, `sdk/lib/wasm-fs/internal/*`, `sdk/gui/internal/widgets/*`, `sdk/wren/runtime/*`, `sdk/system/environment/internal/*` (Startup → `${appDataFolder("startup")}`)
- Modify docs that name the moved paths: `.claude/rules/disc-packages.md`, the VFS section of `CLAUDE.md` (Discs, Startup), `docs/shared-filesystem-policy.md` where it names them.

**Interfaces:** Consumes Task 1. Exported constants that were paths become functions of the same name in lower camel case returning the path (e.g. `SITE_ROOT` → `siteRoot()`), because the bound filesystem is only known at call time.

- [ ] **Step 1: Write the failing test:** in the packages tests, an installed disc is stored under `/Home/Library/packages/Discs/` and is still user-deletable (`isUserReadOnly` false).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Convert** the files above.
- [ ] **Step 4: Run** `bun test sdk/system/packages sdk/system/mail sdk/system/sync sdk/system/web sdk/system/neighbors sdk/lib/linux sdk/system/kernel` and the gate — PASS; no `sdk/` or `shell/` entries remain in the ledger. Browser check: the Startup folder still runs its items (`?welcome=1`), the Sample disc installs from Settings ▸ Packages, Mail opens its inbox.
- [ ] **Step 5: Commit** `refactor(system): service data in app data folders`.

### Task 5: App data folders

**Files (each loses its ledger entry):** every `apps/**` file whose hit is `/Home/Library/<Something>` — Chirp, Wrench, TIC-80 (both `/Home/TIC-80` and `/Home/Library/TIC-80` → one `appDataFolder("tic80")`), Machines, Mac/Executor (`appDataFolder("executor")`), Beacon, Wine, WASM-4, Stickies, ScummVM, Mail, DOS (`appDataFolder("dosbox")`), Calendar (`CALENDAR_ROOT`), Web, and any other. Find them with `rg -l '/Home/Library' apps --glob '!*.test.ts'`.
- Test: `apps/stickies/store.test.ts` (first launch).

**Interfaces:** Consumes Task 1. Each app passes its own manifest id (the `id` in its `manifest.ts`), never another app's.

- [ ] **Step 1: Write the failing test:** Stickies' store on an empty VFS lists no notes and creates its first note under `/Home/Library/stickies`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Convert** the files.
- [ ] **Step 4: Run** `bun test apps/stickies apps/calendar apps/chirp apps/wrench apps/machines apps/tic80 apps/wine apps/dosbox` and the gate — PASS, and `rg -n '/Home/Library' apps --glob '!*.test.ts'` prints nothing. Browser check: Stickies, Calendar and Wrench (create a project, reopen it) on a fresh profile.
- [ ] **Step 5: Commit** `refactor(apps): app data in appDataFolder`.

### Task 6: User folders and whole-filesystem mounts in apps

**Files (each loses its ledger entry):** the remaining `apps/**` hits: `/Home/Documents` (10; e.g. `apps/machines/backends/basiliskii.ts:67` `EXTFS_ROOT`, Atlas' `Atlas Pushpins.json`, Wrench's `Documents/Wrench`), `/Home/Games`, `/Home/Music`, `/Home/Desktop`, `/Home/Pictures`, `/Home/Shared`, bare `/Home` (29: Wine `Z:`, Machines 9p, DOSBox mounts, pickers rooted at home), `/Home/Trash`.

**Interfaces:** Consumes Task 1.

- [ ] **Step 1: Write the failing test:** Wine's drive map (`apps/wine/live-fs.ts` or its test helper) mounts `Z:` at `folder("home")`; with a VFS whose `folder("home")` is stubbed to `/Home`, the mapping is unchanged.
- [ ] **Step 2: Run** — FAIL (it reads the literal).
- [ ] **Step 3: Convert** the files.
- [ ] **Step 4: Run** `bun test apps/` for the touched apps and the gate — PASS; no `apps/` entries remain in the ledger. Browser check: Wine Notepad saves to `Z:\Documents`, Atlas saves a pushpin, Amp lists `/Home/Music`.
- [ ] **Step 5: Commit** `refactor(apps): user folders by name`.

### Task 7: Wren samples, examples, and the ledger's end

**Files:** the `.wap`/`.wren`/`.wrench` hits (4 files under `apps/`), JSDoc `@example`s still naming `/Home` (in `sdk/`, outside `files/internal`), `scripts/check-home-paths.ledger.json` (deleted), `scripts/check-home-paths.mjs` (ledger support removed: any hit fails).

- [ ] **Step 1:** Convert the samples and examples to `Files.folder(...)` / `folder(...)`.
- [ ] **Step 2: Run** `bun test apps/help/wren-examples.test.ts apps/help/ts-examples.test.ts apps/wrench/problems.test.ts sdk/wren/language/diagnostics.test.ts` — PASS (the diagnostics gate runs every shipped sample).
- [ ] **Step 3:** Delete the ledger and the ledger code; extend `check-home-paths.test.ts` with "a file with a hit fails with no ledger".
- [ ] **Step 4: Run** `bun run lint && bun run format:check && bun run typecheck` and the gate test — PASS.
- [ ] **Step 5: Commit** `chore(files): no hard-coded /Home paths remain`.
