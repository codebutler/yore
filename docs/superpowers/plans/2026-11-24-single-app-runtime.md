# Single-App Runtime Implementation Plan

**Issues:** #2650, #2266, #2704

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A packaged TypeScript app carries and boots only what it uses — the window system, its own app record, the real-file backend and the services its code imports — and all standalone apps share one Yore settings and identity store.

**Architecture:** A new composition, `createSingleAppRuntime` (`shell/platforms/macos-app/runtime.ts`), replaces `createDesktopRuntime` in the standalone launcher. It registers the package's one manifest as the app runtime's catalog (no app providers, no installed-apps scan, no Wren, no catalog VFS) and binds only the always-needed seams. Every other service seam stays unbound and throws its existing "not bound" error, rephrased "not available in a standalone app". The build computes which optional host bindings the app's import graph reaches and emits a `main.ts` that imports just those. A shared store in `~/Library/Application Support/Yore/` holds identity and system preferences; app state stays per app.

**Tech Stack:** TypeScript, Bun, the import-graph tools in `scripts/renderer/import-graph.mjs` and `scripts/native/scriptc/glyphs-graph.mjs`, SQLite (Bun).

**Spec:** `docs/superpowers/specs/2026-11-24-standalone-apps-design.md` (Goals 4, 9; non-goal: Wrench packages stay full; plan 6 of 6).

**Depends on:** plan 2 (platform roots), plan 3 (real files), plan 4 (`NativeWindowHost` as the root host).

## Global Constraints

- Baseline (measured 2026-11-24): `apps/glyphs/index.ts` alone is 226 files / 2.35 MB of input; the standalone launcher + Glyphs is 1,687 files / 15.8 MB, 908 of them under `sdk/wren`.
- Target for Glyphs: no file under `sdk/wren/`, `shell/file-manager/`, `sdk/system/speech/`, vendor speech engines, or `shell/app-providers.ts`/`shell/wrap-app-provider.ts` in the standalone graph.
- Unavailable services fail loudly with a message containing "not available in a standalone app" (renderer-boundary rule 3). No silent defaults; `sdk/system/prefs/app-state.ts`'s swallowing `safeGet` is fixed to throw when unbound.
- Shared store: `~/Library/Application Support/Yore/settings.sqlite3` (system preferences: appearance, accent, speech, and the other Settings values read through `sdk/platform/preferences.ts`) and `~/Library/Application Support/Yore/identity.sqlite3` (the keypair). App state and drafts stay in `~/Library/Application Support/Yore/<app id>/`.
- A change to a shared preference in one running app reaches other running apps within 2 s.
- Wrench (`.wap`) packages keep the full bindings; their `.wap` loads from the package's resources (plan 3, Task 5).
- No app-specific branches.

## Review Focus

1. **An app that calls a service it never imported directly** (through `sdk/gui`, e.g. `Link` → the link opener, `Image.file` → files host service). The graph analysis must see transitive imports, so the binding is present. Task 2 tests Glyphs' `Link`.
2. **Two standalone apps writing the shared settings at once.** No lost write and no "database is locked" error. Task 4 tests concurrent writers.
3. **A first launch with no shared store.** Identity and preferences are created once, not per app. Task 4 tests creation by whichever app starts first.
4. **An app quitting while a lazily bound service is starting.** Teardown disposes what was bound and nothing else. Task 1 tests dispose order.
5. **`openApp` for another app id** (a cross-app handoff). It throws "not available in a standalone app", not "unknown app". Task 1 tests it.

---

### Task 1: `createSingleAppRuntime`

**Files:**
- Create: `shell/platforms/macos-app/runtime.ts`, `shell/platforms/macos-app/runtime.test.ts`
- Modify: `shell/platforms/macos-app/session.ts` (`startPackagedSession` uses it), `sdk/system/prefs/app-state.ts` (`safeGet` throws when storage is unbound)

**Interfaces:**
- `export interface SingleAppRuntimeOptions { readonly app: { id: string; manifest: AppManifest }; readonly environment: UiEnvironment; readonly root: DesktopRootHost; readonly files: FileSystemHost; readonly platform: DesktopRuntimeOptions["platform"]; readonly bindings: readonly SingleAppBinding[]; }`
- `export type SingleAppBinding = () => (() => void | Promise<void>) | Promise<() => void | Promise<void>>;` — each binds one optional seam and returns its disposer.
- `export async function createSingleAppRuntime(options: SingleAppRuntimeOptions): Promise<{ windows: DesktopWindowSystem; open(): Promise<void>; requestQuit(): Promise<boolean>; signal: AbortSignal; dispose(): Promise<void> }>` — binds files (`bindFileSystem`), host services `windows`, `widgetState`, `files`; window system + mounts with `options.root`; `createDesktopAppRuntime({ catalog: { [id]: manifest } })`; `bindAppRuntime`; then the `bindings`. It does not import `shell/app-providers.ts`, speech, media, magic, external-drop or file-export modules. `openApp` of any other id rejects with "<id> is not available in a standalone app".

- [ ] **Step 1: Write the failing tests:** with a fake root host and the real-file backend on a temp dir, a minimal fixture app (a `toolkitApp` window) opens and its window registers; `openApp("other")` rejects with the message above; `dispose()` runs binding disposers in reverse order once; reading an app-state key with storage unbound throws.
- [ ] **Step 2: Run** `bun test shell/platforms/macos-app/runtime.test.ts` — FAIL.
- [ ] **Step 3: Implement**; switch `startPackagedSession` to it.
- [ ] **Step 4: Run** — PASS; standalone Glyphs launches and filters (manual).
- [ ] **Step 5: Commit** `feat(standalone): a single-app runtime`.

### Task 2: Bindings chosen from the app's import graph

**Files:**
- Create: `scripts/native/scriptc/standalone/service-bindings.ts` (the table), `scripts/native/scriptc/standalone/service-bindings.test.ts`
- Modify: `scripts/native/scriptc/standalone/build-app.ts` (emit `main.ts` importing only reached bindings)

**Interfaces:**
- `export interface ServiceBinding { readonly service: string; readonly binding: string; }` — `service` is a repo-relative module path whose presence in the app's graph requires the binding (e.g. `sdk/system/speech.ts`, `sdk/platform/link-opener.ts`, `sdk/platform/clipboard.ts`, `sdk/system/audio.ts`, `sdk/system/identity.ts`, `sdk/net/*`), `binding` the module exporting a `SingleAppBinding` default.
- `export async function reachedBindings(entry: string, table: readonly ServiceBinding[]): Promise<ServiceBinding[]>` — over `inspectImportGraph`, value imports only (a type-only import needs no binding).

- [ ] **Step 1: Write the failing tests:** for `apps/glyphs/index.ts` the reached set includes the clipboard and link-opener bindings and excludes speech and audio; for a fixture importing `sdk/system/speech.ts` it includes speech.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** the table (every seam `createDesktopRuntime` binds today that a TS app can reach) and the generator.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(standalone): bind only the services an app imports`.

### Task 3: The size gate

**Files:** Create `scripts/native/scriptc/standalone/graph-size.test.ts`.

- [ ] **Step 1: Write the test:** build the generated standalone `main.ts` for Glyphs in memory (`Bun.build({ write: false, metafile: true })`, the pattern in `scripts/native/scriptc/glyphs-graph.test.mjs`); assert no input under `sdk/wren/`, `shell/file-manager/`, `sdk/system/speech/`, `shell/app-providers.ts`, `shell/wrap-app-provider.ts`; assert input count below 600 and record the count and bytes in the test output.
- [ ] **Step 2: Run** — it must PASS after Tasks 1–2; if not, follow the offending edge (print the import chain with `inspectImportGraph`) and cut it at the composition, not inside an app.
- [ ] **Step 3: Commit** `test(standalone): Glyphs ships without the desktop`.

### Task 4: The shared Yore store

**Files:**
- Create: `shell/platforms/macos-app/shared-store.ts`, `shell/platforms/macos-app/shared-store.test.ts`
- Modify: `shell/platforms/macos-app/launch.ts` (system preferences and identity from the shared store; app storage stays per app), `scripts/native/scriptc/preferences.ts` and `scripts/native/scriptc/identity.ts` if their constructors need a path parameter

**Interfaces:** `export function openSharedYoreStore(root: string): { preferences: StorageHost; identity: IdentityPersistence; watch(onChange: () => void): () => void; dispose(): void }` — SQLite in WAL mode with a busy timeout of 5 s; `watch` polls `PRAGMA data_version` every 500 ms and calls `onChange` when another process wrote.

- [ ] **Step 1: Write the failing tests:** two stores on one temp root: a preference written by A is read by B, and B's `watch` fires within 2 s; 200 interleaved writes from two stores lose none; the identity created by the first store is the one the second reads.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** and wire it into `launch.ts`; the appearance preferences subscribe to `watch`.
- [ ] **Step 4: Run** — PASS. Manual: run standalone Glyphs and Text; change the accent in Text's Settings (or via its command); Glyphs repaints within 2 s.
- [ ] **Step 5: Commit** `feat(standalone): one Yore settings and identity store for every app`.

### Task 5: Verification

- [ ] **Step 1:** Record Glyphs' standalone graph (files, bytes) and the built executable's size, before (base of this branch) and after; put both in the PR description.
- [ ] **Step 2:** Launch standalone Glyphs and Text (Bun host): enumerate and screenshot the features each shows; confirm a cross-app action shows "not available in a standalone app".
- [ ] **Step 3:** `bun run lint && bun run format:check && bun run typecheck` and the targeted tests; open the PR.
